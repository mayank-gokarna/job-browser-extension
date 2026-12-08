'use strict';
// VS Code entry point: runs the bridge inside VS Code with a status-bar indicator.

const vscode = require('vscode');
const { ClaudeRunner, resolveClaudePath } = require('./claude');
const { createBridgeServer, loadOrCreateToken } = require('./server');

let server = null;
let token = null;
let statusItem = null;
let output = null;

function log(m) { output.appendLine(`[${new Date().toLocaleTimeString()}] ${m}`); }

function cfg() { return vscode.workspace.getConfiguration('jobBridge'); }

function claudeSearchDirs() {
  // The Claude Code VS Code extension ships its own CLI binary; use it if nothing else is installed.
  const dirs = [];
  for (const ext of vscode.extensions.all) {
    if (/anthropic\.claude-code/i.test(ext.id)) dirs.push(ext.extensionPath);
  }
  return dirs;
}

function setStatus(text, tooltip) {
  statusItem.text = text;
  statusItem.tooltip = tooltip;
  statusItem.show();
}

async function start() {
  if (server) { vscode.window.showInformationMessage('Job Bridge is already running.'); return; }
  const c = cfg();
  const port = c.get('port', 8765);
  const claudePath = resolveClaudePath(c.get('claudePath', ''), claudeSearchDirs());
  const runner = new ClaudeRunner({
    claudePath,
    model: c.get('model', ''),
    maxConcurrent: c.get('maxConcurrent', 2),
    allowApiKey: c.get('allowApiKey', false),
    log,
  });
  token = token || loadOrCreateToken();
  const v = runner.version();
  log(`Claude Code: ${claudePath} ${v ? '(' + v + ')' : '(NOT FOUND)'}`);
  if (!v) {
    vscode.window.showWarningMessage(`Job Bridge could not run Claude Code ("${claudePath}"). Install Claude Code and run \`claude\` once in a terminal to log in, or set "jobBridge.claudePath".`);
  }
  try {
    server = await createBridgeServer({ port, getToken: () => token, runner, log });
    setStatus(`$(briefcase) Job Bridge :${port}`, 'Claude Job Bridge running. Click to copy the connection token.');
    log(`Listening on http://127.0.0.1:${port}`);
  } catch (e) {
    server = null;
    if (e.code === 'EADDRINUSE') {
      // Usually another VS Code window already runs the bridge; that is fine.
      setStatus(`$(briefcase) Job Bridge :${port} (other window)`, 'Port in use, probably by the bridge in another VS Code window.');
      log(`Port ${port} already in use, probably by another VS Code window.`);
      return;
    }
    setStatus('$(briefcase) Job Bridge off', `Failed: ${e.message}`);
    vscode.window.showErrorMessage(`Job Bridge failed to start: ${e.message}`);
  }
}

function stop() {
  if (server) { server.close(); server = null; log('Stopped'); }
  setStatus('$(briefcase) Job Bridge off', 'Click to copy token. Run "Job Bridge: Start" to start.');
}

async function copyToken() {
  token = token || loadOrCreateToken();
  await vscode.env.clipboard.writeText(token);
  vscode.window.showInformationMessage('Job Bridge token copied. Paste it into the Chrome extension Settings page.');
}

async function regenerateToken() {
  token = loadOrCreateToken(true);
  await vscode.env.clipboard.writeText(token);
  vscode.window.showInformationMessage('New Job Bridge token generated and copied. Update it in the Chrome extension.');
}

function activate(context) {
  output = vscode.window.createOutputChannel('Claude Job Bridge');
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusItem.command = 'jobBridge.copyToken';
  setStatus('$(briefcase) Job Bridge off', 'Not running');

  context.subscriptions.push(
    output, statusItem,
    vscode.commands.registerCommand('jobBridge.start', start),
    vscode.commands.registerCommand('jobBridge.stop', stop),
    vscode.commands.registerCommand('jobBridge.copyToken', copyToken),
    vscode.commands.registerCommand('jobBridge.regenerateToken', regenerateToken),
    vscode.commands.registerCommand('jobBridge.showLog', () => output.show()),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('jobBridge') && server) { stop(); start(); }
    }),
    { dispose: stop },
  );

  if (cfg().get('autoStart', true)) start();
}

function deactivate() { stop(); }

module.exports = { activate, deactivate };
