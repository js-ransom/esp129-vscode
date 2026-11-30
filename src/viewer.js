// "ESP: Run and Show Beside": runs serveESP in a VS Code terminal and shows
// ESP's own browser client in a panel next to the editor.
//
// How it fits together:
//   serveESP file.csm -port N      (integrated terminal; build log shows there)
//   local HTTP server (127.0.0.1)  serves $ESP_ROOT so ESP's page loads over
//                                  http, pointed at port N, with a small shim
//   webview panel (beside)         an <iframe> of that page
//
// ESP's page uses alert/confirm/prompt (≈670 calls). Those are blocked inside
// VS Code panels, so the shim forwards them to VS Code: prompt -> input box,
// confirm -> modal, alert -> notification. prompt() must return a value
// synchronously, so the shim uses a synchronous XHR that the local server
// only answers once you have replied in VS Code.
'use strict';
const vscode = require('vscode');
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
};
const ESP_PAGE = '/ESP/ESP-localhost7681.html';

/** First free TCP port at or above `from`. */
function freePort(from) {
  return new Promise((resolve, reject) => {
    const tryPort = (p) => {
      if (p > from + 200) return reject(new Error('no free port'));
      const srv = net.createServer();
      srv.once('error', () => tryPort(p + 1));
      // bind like serveESP does (all IPv4 interfaces); an IPv6-only test misses it
      srv.listen(p, '0.0.0.0', () => srv.close(() => resolve(p)));
    };
    tryPort(from);
  });
}

/** Resolves once something accepts connections on `port`, or rejects after `ms`. */
function waitForPort(port, ms, isCancelled) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      if (isCancelled()) return reject(new Error('cancelled'));
      const sock = net.connect({ port, host: '127.0.0.1' });
      sock.once('connect', () => {
        sock.destroy();
        resolve();
      });
      sock.once('error', () => {
        sock.destroy();
        if (Date.now() - start > ms) reject(new Error(`serveESP did not start listening on port ${port}`));
        else setTimeout(attempt, 250);
      });
    };
    attempt();
  });
}

const SHIM = (token) => `
// Added by the ESP VS Code extension: route browser dialogs to VS Code.
(function () {
  var TOKEN = ${JSON.stringify(token)};
  function ask(kind, message, value, sync) {
    var xhr = new XMLHttpRequest();
    xhr.open('POST', '/__vscode/dialog', !sync);
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.setRequestHeader('X-ESP-Token', TOKEN);
    xhr.send(JSON.stringify({ kind: kind, message: String(message === undefined ? '' : message), value: value }));
    if (!sync) return null;
    try { return JSON.parse(xhr.responseText).result; } catch (e) { return null; }
  }
  window.alert = function (m) { ask('alert', m, null, false); };
  window.confirm = function (m) { return ask('confirm', m, null, true) === true; };
  window.prompt = function (m, d) { return ask('prompt', m, d === undefined ? '' : String(d), true); };
  window.open = function (url) {
    ask('open', new URL(url, location.href).href, null, false);
    return null;
  };
})();
`;

class EspViewer {
  constructor(context, getEspRoot, output) {
    this.context = context;
    this.getEspRoot = getEspRoot;
    this.output = output;
    this.panel = null;
    this.terminal = null;
    this.server = null;
    this.httpPort = 0;
    this.token = crypto.randomBytes(16).toString('hex');
    this.file = null;
    this.espPort = 0;
    this.generation = 0; // bumps on every (re)start so stale waits give up
    this.testAnswer = undefined; // integration tests: answer dialogs without UI
    this.lastAlert = null;
  }

  // ------------------------------------------------------------ http server
  async ensureServer() {
    if (this.server) return;
    const root = this.getEspRoot();
    this.server = http.createServer((req, res) => this.handle(root, req, res));
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', resolve);
    });
    this.httpPort = this.server.address().port;
    this.output.appendLine(`[viewer] serving ${root} on http://127.0.0.1:${this.httpPort}`);
  }

  handle(root, req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/__vscode/shim.js') {
      res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-store' });
      return res.end(SHIM(this.token));
    }
    if (url.pathname === '/__vscode/selftest.html') {
      // proves prompt()/confirm() round-trip through VS Code from inside the panel
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
      return res.end('<!doctype html><script src="/__vscode/shim.js"></script><script>' +
        'var v = prompt("selftest", "x"); var c = confirm("selftest?"); alert("SELFTEST:" + v + ":" + c);' +
        'document.write("prompt returned " + v + ", confirm returned " + c);</script>');
    }
    if (url.pathname === '/__vscode/dialog' && req.method === 'POST') {
      if (req.headers['x-esp-token'] !== this.token) {
        res.writeHead(403);
        return res.end();
      }
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => this.dialog(body, res));
      return;
    }
    // static files from $ESP_ROOT, never outside it
    const file = path.normalize(path.join(root, decodeURIComponent(url.pathname)));
    if (!file.startsWith(path.normalize(root + path.sep))) {
      res.writeHead(403);
      return res.end();
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404);
        return res.end();
      }
      const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
      if (url.pathname === ESP_PAGE) {
        let html = data.toString('latin1');
        html = html.replace('<head>', '<head>\n    <script type="text/javascript" src="/__vscode/shim.js"></script>');
        html = html.replace(
          /var url = "Localhost:7681";/,
          'var url = "localhost:" + (new URLSearchParams(location.search).get("port") || "7681");'
        );
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
        return res.end(Buffer.from(html, 'latin1'));
      }
      res.writeHead(200, { 'Content-Type': type });
      res.end(data);
    });
  }

  async dialog(body, res) {
    let msg;
    try {
      msg = JSON.parse(body);
    } catch {
      res.writeHead(400);
      return res.end();
    }
    const reply = (result) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ result }));
    };
    const text = String(msg.message || '').trim();
    this.output.appendLine(`[viewer] ${msg.kind}: ${text.replace(/\n/g, ' | ')}`);
    if (msg.kind === 'alert') this.lastAlert = text;
    if (this.testAnswer !== undefined) {
      return reply(msg.kind === 'prompt' ? this.testAnswer : msg.kind === 'confirm' ? true : null);
    }
    switch (msg.kind) {
      case 'alert':
        reply(null); // alert() returns nothing, so don't block the page
        if (/error|fail|cannot|not /i.test(text)) vscode.window.showWarningMessage(`ESP: ${text}`);
        else vscode.window.showInformationMessage(`ESP: ${text}`);
        return;
      case 'confirm': {
        const pick = await vscode.window.showWarningMessage('ESP', { modal: true, detail: text }, 'OK');
        return reply(pick === 'OK');
      }
      case 'prompt': {
        const lines = text.split('\n');
        const value = await vscode.window.showInputBox({
          title: 'ESP',
          prompt: lines.join('  '),
          value: msg.value === null || msg.value === undefined ? '' : String(msg.value),
          ignoreFocusOut: true,
        });
        return reply(value === undefined ? null : value);
      }
      case 'open': {
        reply(null);
        // ESP-help.html and friends: open in your normal browser
        return vscode.env.openExternal(vscode.Uri.parse(text));
      }
      default:
        reply(null);
    }
  }

  // ------------------------------------------------------- serveESP process
  async start(document) {
    const root = this.getEspRoot();
    const env = path.join(root, 'ESPenv.sh');
    if (!fs.existsSync(env) || !fs.existsSync(path.join(root, 'ESP', 'ESP-localhost7681.html'))) {
      const pick = await vscode.window.showErrorMessage(
        `Could not find ESP in "${root}". Set "esp129.espRoot" to your EngSketchPad folder.`,
        'Open Settings'
      );
      if (pick) vscode.commands.executeCommand('workbench.action.openSettings', 'esp129.espRoot');
      return;
    }
    await this.ensureServer();
    this.file = document.uri.fsPath;
    const gen = ++this.generation;

    // a new serveESP each time: the old one is stopped with its terminal
    this.stopServeEsp();
    this.espPort = await freePort(7690);
    const quote = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
    this.terminal = vscode.window.createTerminal({
      name: `ESP: ${path.basename(this.file)}`,
      cwd: path.dirname(this.file),
      iconPath: new vscode.ThemeIcon('symbol-structure'),
    });
    const thisTerminal = this.terminal;
    this.terminal.sendText(
      `cd ${quote(path.dirname(this.file))} && source ${quote(env)} && unset ESP_START && ` +
        `serveESP ${quote(path.basename(this.file))} -port ${this.espPort}`
    );
    this.terminal.show(true); // show the build log without stealing focus

    this.showPanel();
    this.post({ type: 'status', text: `Building ${path.basename(this.file)} in serveESP (port ${this.espPort})…` });
    try {
      await waitForPort(this.espPort, 60000, () => gen !== this.generation);
    } catch (err) {
      if (gen !== this.generation) return;
      this.post({ type: 'status', text: `serveESP did not start. Check the "${thisTerminal.name}" terminal for the error.`, error: true });
      return;
    }
    if (gen !== this.generation || !this.panel) return;
    const pageUri = await vscode.env.asExternalUri(
      vscode.Uri.parse(`http://127.0.0.1:${this.httpPort}${ESP_PAGE}?port=${this.espPort}&t=${Date.now()}`)
    );
    this.post({ type: 'load', url: pageUri.toString(true) });
  }

  /** Integration tests only: load the dialog self-test page in the panel. */
  async selfTest(answer) {
    this.testAnswer = answer;
    this.lastAlert = null;
    const uri = await vscode.env.asExternalUri(vscode.Uri.parse(`http://127.0.0.1:${this.httpPort}/__vscode/selftest.html?t=${Date.now()}`));
    this.post({ type: 'load', url: uri.toString(true) });
  }

  rebuild() {
    if (!this.file || !this.panel) return;
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === this.file);
    return this.start(doc || { uri: vscode.Uri.file(this.file) });
  }

  /** Rebuild when the viewed file, or a .udc next to it, is saved. */
  onSave(document) {
    if (!this.panel || !this.file || document.languageId !== 'opencsm') return;
    if (!vscode.workspace.getConfiguration('esp129').get('viewer.rebuildOnSave')) return;
    const same = document.uri.fsPath === this.file;
    const udcNearby = document.uri.fsPath.toLowerCase().endsWith('.udc') && document.uri.fsPath.startsWith(path.dirname(this.file));
    if (same || udcNearby) this.rebuild();
  }

  // ------------------------------------------------------------------ panel
  showPanel() {
    const title = `ESP · ${path.basename(this.file)}`;
    if (this.panel) {
      this.panel.title = title;
      this.panel.reveal(undefined, true);
      return;
    }
    this.panel = vscode.window.createWebviewPanel('esp129.viewer', title, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true }, {
      enableScripts: true,
      retainContextWhenHidden: true, // keep the ESP connection alive in background tabs
      localResourceRoots: [],
    });
    const logo = path.join(this.getEspRoot(), 'ESP', 'esp_logo.png');
    if (fs.existsSync(logo)) this.panel.iconPath = vscode.Uri.file(logo);
    this.panel.webview.html = this.html();
    this.panel.webview.onDidReceiveMessage((m) => {
      if (m && m.type === 'rebuild') this.rebuild();
      if (m && m.type === 'external' && this.espPort) {
        vscode.env.openExternal(vscode.Uri.parse(`http://127.0.0.1:${this.httpPort}${ESP_PAGE}?port=${this.espPort}`));
      }
    });
    this.panel.onDidDispose(() => {
      this.panel = null;
      this.generation++;
      this.stopServeEsp(); // closing the view ends the session
    });
  }

  /** Stops serveESP (with its terminal) and removes the portNNNN.jrnl it wrote. */
  stopServeEsp() {
    if (this.terminal) this.terminal.dispose();
    this.terminal = null;
    if (this.file && this.espPort) {
      const jrnl = path.join(path.dirname(this.file), `port${this.espPort}.jrnl`);
      setTimeout(() => fs.unlink(jrnl, () => {}), 1500); // after serveESP has exited
    }
  }

  post(message) {
    if (this.panel) this.panel.webview.postMessage(message);
  }

  html() {
    const nonce = crypto.randomBytes(16).toString('base64');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src http://127.0.0.1:* http://localhost:* https:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
  html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; background: var(--vscode-editor-background); }
  iframe { border: 0; width: 100%; height: 100%; display: none; background: #fff; }
  #status { position: absolute; inset: 0; display: flex; flex-direction: column; gap: 12px; align-items: center; justify-content: center;
            font: 13px var(--vscode-font-family); color: var(--vscode-descriptionForeground); text-align: center; padding: 24px; }
  #status.error { color: var(--vscode-errorForeground); }
  #bar { position: absolute; right: 8px; bottom: 8px; display: flex; gap: 6px; opacity: .25; transition: opacity .15s; }
  #bar:hover { opacity: 1; }
  button { font: 12px var(--vscode-font-family); color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground);
           border: 0; border-radius: 3px; padding: 4px 8px; cursor: pointer; }
  button:hover { background: var(--vscode-button-secondaryHoverBackground); }
</style>
</head>
<body>
  <div id="status">Starting ESP…</div>
  <iframe id="esp" title="Engineering Sketch Pad" allow="clipboard-read; clipboard-write"></iframe>
  <div id="bar">
    <button id="rebuild" title="Restart serveESP and reload the model">Rebuild</button>
    <button id="external" title="Open this session in your web browser">Open in browser</button>
  </div>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const frame = document.getElementById('esp');
  const status = document.getElementById('status');
  document.getElementById('rebuild').onclick = () => vscode.postMessage({ type: 'rebuild' });
  document.getElementById('external').onclick = () => vscode.postMessage({ type: 'external' });
  window.addEventListener('message', (e) => {
    const m = e.data;
    if (m.type === 'status') {
      status.textContent = m.text;
      status.className = m.error ? 'error' : '';
      status.style.display = 'flex';
      if (m.error) frame.style.display = 'none';
    } else if (m.type === 'load') {
      frame.src = m.url;
      frame.onload = () => { status.style.display = 'none'; frame.style.display = 'block'; };
    }
  });
</script>
</body>
</html>`;
  }

  dispose() {
    this.generation++;
    if (this.panel) this.panel.dispose();
    this.stopServeEsp();
    if (this.server) this.server.close();
    this.server = null;
  }
}

module.exports = { EspViewer, SHIM, freePort, waitForPort };
