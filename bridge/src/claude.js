'use strict';
// Runs Claude Code headlessly (`claude -p`) using the user's own Claude Code login.
// No API key is used: ANTHROPIC_API_KEY is stripped from the child env unless allowed.

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const IS_WIN = process.platform === 'win32';

function exists(p) {
  try { return !!p && fs.statSync(p).isFile(); } catch { return false; }
}

function onPath(cmd) {
  const r = spawnSync(IS_WIN ? 'where' : 'which', [cmd], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  const first = (r.stdout || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (IS_WIN) return first.find(p => /\.exe$/i.test(p)) || first[0] || null;
  return first[0] || null;
}

// Search a folder (shallow) for a bundled claude binary, e.g. inside the Claude Code VS Code extension.
function findIn(dir, depth = 4) {
  if (!dir || depth < 0) return null;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  const names = IS_WIN ? ['claude.exe'] : ['claude'];
  for (const e of entries) {
    if (e.isFile() && names.includes(e.name)) return path.join(dir, e.name);
  }
  for (const e of entries) {
    if (e.isDirectory() && e.name !== 'node_modules' && !e.name.startsWith('.')) {
      const hit = findIn(path.join(dir, e.name), depth - 1);
      if (hit) return hit;
    }
  }
  return null;
}

/** Work out which Claude Code executable to run. */
function resolveClaudePath(configured, extraSearchDirs = []) {
  if (configured) return configured;
  const fromPath = onPath('claude');
  if (fromPath) return fromPath;
  const home = os.homedir();
  const candidates = IS_WIN
    ? [path.join(home, '.local', 'bin', 'claude.exe'), path.join(home, 'AppData', 'Roaming', 'npm', 'claude.cmd')]
    : [path.join(home, '.local', 'bin', 'claude'), path.join(home, '.claude', 'local', 'claude'), '/usr/local/bin/claude', '/opt/homebrew/bin/claude'];
  for (const c of candidates) if (exists(c)) return c;
  for (const d of extraSearchDirs) {
    const hit = findIn(d);
    if (hit) return hit;
  }
  return 'claude';
}

function extractJson(text) {
  if (!text) throw new Error('Empty reply from Claude');
  let t = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch { /* fall through */ }
  const s = t.indexOf('{');
  const e = t.lastIndexOf('}');
  if (s >= 0 && e > s) return JSON.parse(t.slice(s, e + 1));
  throw new Error('Claude did not return JSON: ' + t.slice(0, 200));
}

// Quote one argument for cmd.exe when we have to go through a shell (.cmd shims on Windows).
function winQuote(a) {
  if (a === '') return '""';
  if (!/[\s"&|<>^%]/.test(a)) return a;
  return '"' + a.replace(/"/g, '""') + '"';
}

class ClaudeRunner {
  constructor(opts = {}) {
    this.claudePath = opts.claudePath || 'claude';
    this.model = opts.model || '';
    this.max = Math.max(1, opts.maxConcurrent || 2);
    this.timeoutMs = opts.timeoutMs || 240000;
    this.allowApiKey = !!opts.allowApiKey;
    this.log = opts.log || (() => {});
    this.active = 0;
    this.queue = [];
    // Empty scratch directory so Claude never sees any project files.
    this.workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-bridge-'));
  }

  version() {
    const useShell = IS_WIN && !/\.exe$/i.test(this.claudePath);
    const r = spawnSync(useShell ? winQuote(this.claudePath) : this.claudePath, ['--version'], { encoding: 'utf8', shell: useShell, timeout: 20000 });
    if (r.error || r.status !== 0) return null;
    return (r.stdout || '').trim();
  }

  /** Queue a Claude call. Resolves to the parsed JSON object. */
  run({ system, prompt, schema }) {
    return new Promise((resolve, reject) => {
      this.queue.push({ system, prompt, schema, resolve, reject });
      this._pump();
    });
  }

  _pump() {
    while (this.active < this.max && this.queue.length) {
      const job = this.queue.shift();
      this.active++;
      this._exec(job).then(job.resolve, job.reject).finally(() => { this.active--; this._pump(); });
    }
  }

  _exec({ system, prompt, schema }) {
    const useShell = IS_WIN && !/\.exe$/i.test(this.claudePath);
    const args = [
      '-p',
      '--output-format', 'json',
      '--tools', '',               // no tools at all: pure text-in / JSON-out
      '--strict-mcp-config',       // ignore any MCP servers the user has configured
      '--no-session-persistence',
    ];
    if (this.model) args.push('--model', this.model);

    // Long text (system prompt + schema) goes through stdin so nothing hits command-line limits.
    let fullPrompt = '';
    if (system) fullPrompt += `<instructions>\n${system}\n</instructions>\n\n`;
    if (schema) {
      if (!useShell) args.push('--json-schema', JSON.stringify(schema));
      fullPrompt += `Return ONLY a JSON object that matches this JSON Schema (no prose, no code fences):\n${JSON.stringify(schema)}\n\n`;
    }
    fullPrompt += prompt;

    const env = { ...process.env };
    if (!this.allowApiKey) {
      delete env.ANTHROPIC_API_KEY;
      delete env.ANTHROPIC_AUTH_TOKEN;
    }

    const cmd = useShell ? [this.claudePath, ...args].map(winQuote).join(' ') : this.claudePath;
    const started = Date.now();

    return new Promise((resolve, reject) => {
      const child = useShell
        ? spawn(cmd, { cwd: this.workDir, env, shell: true, windowsHide: true })
        : spawn(cmd, args, { cwd: this.workDir, env, windowsHide: true });
      let out = '';
      let err = '';
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error(`Claude timed out after ${Math.round(this.timeoutMs / 1000)}s`));
      }, this.timeoutMs);

      child.stdout.on('data', d => { out += d; });
      child.stderr.on('data', d => { err += d; });
      child.on('error', e => {
        clearTimeout(timer);
        reject(new Error(`Could not start Claude Code at "${this.claudePath}": ${e.message}. Install it and run \`claude\` once to log in, or set jobBridge.claudePath.`));
      });
      child.on('close', code => {
        clearTimeout(timer);
        const secs = ((Date.now() - started) / 1000).toFixed(1);
        let envelope;
        try { envelope = JSON.parse(out); } catch {
          return reject(new Error(`Claude exited (${code}) without JSON output. ${err.trim().slice(0, 400) || out.trim().slice(0, 400)}`));
        }
        if (envelope.is_error) {
          return reject(new Error(`Claude error: ${String(envelope.result || envelope.subtype || 'unknown').slice(0, 400)}`));
        }
        this.log(`Claude call done in ${secs}s`);
        try {
          resolve(envelope.structured_output && typeof envelope.structured_output === 'object'
            ? envelope.structured_output
            : extractJson(envelope.result));
        } catch (e) { reject(e); }
      });

      child.stdin.on('error', () => {});
      child.stdin.end(fullPrompt);
    });
  }
}

module.exports = { ClaudeRunner, resolveClaudePath, extractJson };
