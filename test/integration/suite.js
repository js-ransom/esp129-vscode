// Executed inside VS Code by run.js. Exercises the real extension: language
// detection, grammar tokens (via the theme), diagnostics, quick fixes, hover,
// completion, signature help, go-to-definition and the outline.
'use strict';
const assert = require('assert');
const path = require('path');
const vscode = require('vscode');

const samples = path.resolve(__dirname, '..', '..', 'samples');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(file) {
  const doc = await vscode.workspace.openTextDocument(path.join(samples, file));
  await vscode.window.showTextDocument(doc);
  return doc;
}

async function diagnosticsFor(uri, atLeast = 1) {
  for (let i = 0; i < 50; i++) {
    const d = vscode.languages.getDiagnostics(uri).filter((x) => x.source === 'ESP');
    if (d.length >= atLeast) return d;
    await sleep(100);
  }
  return vscode.languages.getDiagnostics(uri).filter((x) => x.source === 'ESP');
}

const posOf = (doc, needle, offset = 0) => {
  const i = doc.getText().indexOf(needle);
  assert.ok(i >= 0, `"${needle}" not in ${doc.fileName}`);
  return doc.positionAt(i + offset);
};

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

check('.csm files open as OpenCSM', async () => {
  const doc = await open('sample.csm');
  assert.strictEqual(doc.languageId, 'opencsm');
});

check('the clean sample has no ESP diagnostics', async () => {
  const doc = await open('sample.csm');
  await sleep(500);
  assert.deepStrictEqual(vscode.languages.getDiagnostics(doc.uri).filter((d) => d.source === 'ESP'), []);
});

check('mistakes.csm gets a squiggle on each planted mistake', async () => {
  const doc = await open('mistakes.csm');
  const diags = await diagnosticsFor(doc.uri, 14);
  assert.ok(diags.length >= 14, `only ${diags.length} diagnostics`);
  const spna = diags.find((d) => d.message.includes("'spna'"));
  assert.strictEqual(doc.getText(spna.range), 'spna');
  assert.strictEqual(spna.severity, vscode.DiagnosticSeverity.Warning);
  const tr = diags.find((d) => d.message.includes('TRANSLAT'));
  assert.strictEqual(tr.severity, vscode.DiagnosticSeverity.Error);
});

check('quick fix offers and applies the suggestion', async () => {
  const doc = await open('mistakes.csm');
  const diags = await diagnosticsFor(doc.uri, 14);
  const spna = diags.find((d) => d.message.includes("'spna'"));
  const actions = await vscode.commands.executeCommand('vscode.executeCodeActionProvider', doc.uri, spna.range, vscode.CodeActionKind.QuickFix.value);
  const fix = actions.find((a) => a.title === "Change to 'span'");
  assert.ok(fix, `actions: ${actions.map((a) => a.title).join(', ')}`);
  await vscode.workspace.applyEdit(fix.edit);
  assert.ok(doc.lineAt(spna.range.start.line).text.includes('span*chord'));
  await vscode.commands.executeCommand('workbench.action.files.revert');
});

check('hover on a command shows the ESP reference', async () => {
  const doc = await open('sample.csm');
  const hovers = await vscode.commands.executeCommand('vscode.executeHoverProvider', doc.uri, posOf(doc, 'CYLINDER', 2));
  const text = hovers.flatMap((h) => h.contents.map((c) => c.value || c)).join('\n');
  assert.ok(text.includes('CYLINDER xbeg ybeg zbeg xend yend zend radius'), text);
});

check('hover on a UDP argument and on a parameter', async () => {
  const doc = await open('sample.csm');
  let hovers = await vscode.commands.executeCommand('vscode.executeHoverProvider', doc.uri, posOf(doc, 'thickness 0.12', 3));
  let text = hovers.flatMap((h) => h.contents.map((c) => c.value || c)).join('\n');
  assert.ok(/maximum thickness/.test(text), text);
  hovers = await vscode.commands.executeCommand('vscode.executeHoverProvider', doc.uri, posOf(doc, 'half_w  0', 1));
  text = hovers.flatMap((h) => h.contents.map((c) => c.value || c)).join('\n');
  assert.ok(text.includes('SET       half_w   width/2'), text);
});

check('completion: commands at line start, parameters in arguments', async () => {
  const doc = await open('sample.csm');
  const end = posOf(doc, 'END');
  let list = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', doc.uri, end);
  assert.ok(list.items.some((i) => i.label === 'TRANSLATE'), 'TRANSLATE not offered');
  const arg = posOf(doc, 'BOX       0  -half_w', 10);
  list = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', doc.uri, arg);
  const labels = list.items.map((i) => (typeof i.label === 'string' ? i.label : i.label.label));
  for (const want of ['length', 'sqrt', '@volume']) assert.ok(labels.includes(want), `${want} not offered`);
});

check('signature help while typing arguments', async () => {
  const doc = await open('sample.csm');
  const help = await vscode.commands.executeCommand('vscode.executeSignatureHelpProvider', doc.uri, posOf(doc, 'BOX       0  -half_w', 13), ' ');
  assert.ok(help && help.signatures[0].label.startsWith('BOX'), JSON.stringify(help));
  assert.strictEqual(help.activeParameter, 1);
});

check('go to definition: parameter -> DESPMTR, RESTORE -> STORE', async () => {
  const doc = await open('sample.csm');
  let locs = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', doc.uri, posOf(doc, 'thick+0.1', 1));
  assert.strictEqual(locs[0].range.start.line, posOf(doc, 'DESPMTR   thick').line);
  locs = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', doc.uri, posOf(doc, 'RESTORE   plate', 11));
  assert.strictEqual(locs[0].range.start.line, posOf(doc, 'STORE     plate').line);
});

check('outline lists parameters, stored bodies and sections', async () => {
  const doc = await open('sample.csm');
  const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', doc.uri);
  const names = symbols.map((s) => s.name);
  for (const want of ['length', 'plate', 'parameters', 'strut']) assert.ok(names.includes(want), `${want} missing: ${names}`);
});

check('the ESP themes and commands are registered', async () => {
  const ext = vscode.extensions.all.find((e) => e.packageJSON.name === 'esp129-opencsm');
  assert.ok(ext && ext.isActive);
  const labels = ext.packageJSON.contributes.themes.map((t) => t.label);
  assert.deepStrictEqual(labels, ['ESP Dark', 'ESP Light']);
  await vscode.workspace.getConfiguration('workbench').update('colorTheme', 'ESP Dark', vscode.ConfigurationTarget.Global);
  assert.strictEqual(vscode.workspace.getConfiguration('workbench').get('colorTheme'), 'ESP Dark');
  const cmds = await vscode.commands.getCommands(true);
  assert.ok(cmds.includes('esp129.openInEsp') && cmds.includes('esp129.buildBatch'));
});

check('Run and Show Beside: serveESP starts and the side panel connects to it', async () => {
  const fs = require('fs');
  const os = require('os');
  const { execSync } = require('child_process');
  const espRoot = path.join(os.homedir(), 'ESP129', 'EngSketchPad');
  if (!fs.existsSync(path.join(espRoot, 'ESPenv.sh'))) return console.log('    (skipped: no ESP install)');
  await open('sample.csm');
  await vscode.commands.executeCommand('esp129.runBeside');
  let state;
  let established = '';
  for (let i = 0; i < 120; i++) {
    state = await vscode.commands.executeCommand('esp129._viewerState');
    if (state.espPort) {
      try {
        established = execSync(`lsof -nP -iTCP:${state.espPort} -sTCP:ESTABLISHED`, { encoding: 'utf8' });
      } catch {
        established = '';
      }
      if (/serveESP/.test(established)) break;
    }
    await sleep(250);
  }
  assert.ok(state.panel, 'no side panel');
  assert.ok(state.espPort >= 7690, `unexpected port ${state.espPort}`);
  assert.ok(/serveESP/.test(established), `nothing connected to serveESP on ${state.espPort}`);
  const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs.map((t) => `${g.viewColumn}:${t.label}`));
  assert.ok(tabs.some((t) => /^2:ESP · sample\.csm$/.test(t)), `tabs: ${tabs}`);
  if (process.env.ESP_SCREENSHOT) {
    await sleep(2500);
    try {
      execSync(`swift ${JSON.stringify(path.join(__dirname, 'window-shot.swift'))} "sample.csm" ${JSON.stringify(process.env.ESP_SCREENSHOT)}`, { stdio: 'inherit' });
    } catch (e) {
      console.log('    (screenshot failed: ' + e.message + ')');
    }
  }
  // ESP's prompt()/confirm() reach VS Code and the answers come back
  await vscode.commands.executeCommand('esp129._viewerSelfTest', 'hello from VS Code');
  let alertText = null;
  for (let i = 0; i < 60 && !alertText; i++) {
    alertText = (await vscode.commands.executeCommand('esp129._viewerState')).lastAlert;
    await sleep(250);
  }
  assert.strictEqual(alertText, 'SELFTEST:hello from VS Code:true');

  // closing the panel stops serveESP
  const port = state.espPort;
  const tab = vscode.window.tabGroups.all.flatMap((g) => g.tabs).find((t) => t.label === 'ESP · sample.csm');
  await vscode.window.tabGroups.close(tab);
  for (let i = 0; i < 40; i++) {
    try {
      execSync(`lsof -nP -iTCP:${port} -sTCP:LISTEN`);
    } catch {
      // nothing listening any more; its journal file is cleaned up too
      await sleep(2500);
      const jrnl = path.join(samples, `port${port}.jrnl`);
      assert.ok(!fs.existsSync(jrnl), `${jrnl} left behind`);
      return;
    }
    await sleep(250);
  }
  assert.fail(`serveESP still listening on ${port} after the panel closed`);
});

// entry point used by @vscode/test-electron
exports.run = async function run() {
  let failed = 0;
  for (const [name, fn] of checks) {
    try {
      await fn();
      console.log(`  ✔ ${name}`);
    } catch (err) {
      failed++;
      console.log(`  ✖ ${name}\n      ${String(err && err.message).split('\n').join('\n      ')}`);
    }
  }
  console.log(`\n${checks.length - failed}/${checks.length} integration checks passed`);
  if (failed) throw new Error(`${failed} integration check(s) failed`);
};
