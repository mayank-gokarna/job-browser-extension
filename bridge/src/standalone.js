#!/usr/bin/env node
'use strict';
// Run the bridge without VS Code:  node src/standalone.js [--chromebook] [--port 8765] [--claude /path/to/claude] [--model sonnet]

const { ClaudeRunner, resolveClaudePath } = require('./claude');
const { createBridgeServer, loadOrCreateToken, TOKEN_FILE } = require('./server');

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

(async () => {
  const port = Number(arg('port', process.env.JOB_BRIDGE_PORT || 8765));
  // --chromebook: listen on the Linux container's network so ChromeOS's Chrome can reach it.
  const chromebook = process.argv.includes('--chromebook');
  const host = arg('host', chromebook ? '0.0.0.0' : '127.0.0.1');
  const claudePath = resolveClaudePath(arg('claude', process.env.JOB_BRIDGE_CLAUDE || ''));
  const log = m => console.log(`[${new Date().toLocaleTimeString()}] ${m}`);
  const runner = new ClaudeRunner({
    claudePath,
    model: arg('model', process.env.JOB_BRIDGE_MODEL || ''),
    maxConcurrent: Number(arg('concurrency', 2)),
    allowApiKey: process.argv.includes('--allow-api-key'),
    log,
  });
  const token = loadOrCreateToken(process.argv.includes('--new-token'));
  const v = runner.version();
  if (!v) log(`WARNING: could not run Claude Code at "${claudePath}". Install it and run \`claude\` once to log in, or pass --claude <path>.`);
  await createBridgeServer({ port, host, getToken: () => token, runner, log });
  const url = chromebook ? `http://penguin.linux.test:${port}` : `http://127.0.0.1:${port}`;
  console.log(`\nClaude Job Bridge running. Bridge URL for the extension: ${url}`);
  console.log(`Claude Code: ${claudePath} ${v ? '(' + v + ')' : '(not found)'}`);
  console.log(`Connection token (paste into the extension's Settings): ${token}`);
  console.log(`(token stored in ${TOKEN_FILE})\n`);
})().catch(e => { console.error(e.message); process.exit(1); });
