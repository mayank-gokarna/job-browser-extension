'use strict';
// Local HTTP server (127.0.0.1 only) used by the Chrome extension.

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { cvToText } = require('./cv');
const P = require('./prompts');

const MAX_BODY = 20 * 1024 * 1024;
const TOKEN_FILE = path.join(os.homedir(), '.claude-job-bridge', 'token');

function loadOrCreateToken(regenerate = false) {
  try {
    if (!regenerate) {
      const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
      if (t.length >= 32) return t;
    }
  } catch { /* create below */ }
  const t = crypto.randomBytes(24).toString('hex');
  fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
  fs.writeFileSync(TOKEN_FILE, t, { mode: 0o600 });
  return t;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('Request too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// Hostnames the browser may use to reach us. IP literals are always fine (DNS rebinding needs a domain).
// penguin.linux.test is how ChromeOS reaches its Linux (Crostini) container.
const ALLOWED_HOSTNAMES = ['localhost', 'penguin.linux.test'];

function hostAllowed(hostHeader) {
  const h = String(hostHeader || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  return ALLOWED_HOSTNAMES.includes(h) || /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':');
}

function createBridgeServer({ port, host = '127.0.0.1', getToken, runner, log = () => {} }) {
  const routes = {
    'GET /health': async () => ({ ok: true, name: 'claude-job-bridge', version: '1.0.0', claude: runner.version() || null, queue: runner.queue.length, active: runner.active }),

    'POST /cv/parse': async (b) => {
      const text = await cvToText(b);
      if (text.length < 80) throw Object.assign(new Error('Could not read text from this CV (is it a scanned image?). Try a text-based PDF or DOCX.'), { status: 422 });
      const summary = b.summarise === false ? null : await runner.run(P.cvSummaryPrompt(text));
      return { text, summary };
    },

    'POST /jobs/triage': async (b) => {
      const jobs = (b.jobs || []).slice(0, 60);
      if (!jobs.length) return { results: [] };
      if (!b.cvs?.length) throw Object.assign(new Error('Add at least one CV first'), { status: 400 });
      // Batch so each Claude call stays small.
      const out = [];
      for (let i = 0; i < jobs.length; i += 20) {
        const r = await runner.run(P.triagePrompt({ cvs: b.cvs, jobs: jobs.slice(i, i + 20), prefs: b.prefs }));
        out.push(...(r.results || []));
      }
      return { results: out };
    },

    'POST /jobs/analyse': async (b) => {
      if (!b.job?.description) throw Object.assign(new Error('No job description found on this page'), { status: 400 });
      if (!b.cvs?.length) throw Object.assign(new Error('Add at least one CV first'), { status: 400 });
      return runner.run(P.analysePrompt(b));
    },

    'POST /form/answer': async (b) => {
      if (!b.fields?.length) return { answers: [] };
      return runner.run(P.formPrompt(b));
    },

    'POST /cover-letter': async (b) => runner.run(P.coverPrompt(b)),
  };

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin || '';
    // Only the Chrome extension may call us from a browser.
    if (origin.startsWith('chrome-extension://')) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Bridge-Token');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    }
    const send = (status, obj) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };

    // DNS-rebinding guard: only accept loopback Host headers.
    if (!hostAllowed(req.headers.host)) return send(403, { error: 'Bad host' });
    if (origin && !origin.startsWith('chrome-extension://')) return send(403, { error: 'Origin not allowed' });
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

    const url = new URL(req.url, 'http://127.0.0.1');
    const key = `${req.method} ${url.pathname}`;
    const handler = routes[key];
    if (!handler) return send(404, { error: 'Not found' });
    if (!safeEqual(req.headers['x-bridge-token'], getToken())) return send(401, { error: 'Wrong or missing bridge token. Copy it from VS Code: "Job Bridge: Copy connection token".' });

    const t0 = Date.now();
    try {
      const body = req.method === 'POST' ? await readBody(req) : {};
      const result = await handler(body);
      log(`${key} ok (${Date.now() - t0} ms)`);
      send(200, result);
    } catch (e) {
      log(`${key} failed: ${e.message}`);
      send(e.status || 500, { error: e.message });
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      resolve(server);
    });
  });
}

module.exports = { createBridgeServer, loadOrCreateToken, TOKEN_FILE };
