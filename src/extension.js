// VS Code glue: hover help, argument hints, go to definition, outline, and running ESP (terminal / side panel).
// Highlighting itself is declarative (syntaxes/, themes/, language-configuration.json).
'use strict';
const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { analyze, signatureOf, docs } = require('./analyzer');
const { EspViewer } = require('./viewer');

const LANG = 'opencsm';
const SELECTOR = { language: LANG };
const DOT_SUFFIX_DOCS = {
  nrow: 'number of rows in x (0 if a string)',
  ncol: 'number of columns in x (0 if a string)',
  size: 'number of elements in x, or length of string x',
  sum: 'sum of the elements of x',
  norm: 'norm of the elements of x: sqrt(x[1]^2 + x[2]^2 + ...)',
  min: 'minimum value in x',
  max: 'maximum value in x',
  dot: 'velocity (sensitivity) of x',
};

// ------------------------------------------------------------------ helpers
const config = () => vscode.workspace.getConfiguration('esp129');
const expandHome = (p) => (p && p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p);
const espRoot = () => expandHome(config().get('espRoot')) || process.env.ESP_ROOT || '';

/** Which statement (and argument index) the cursor is in, on this line. */
function statementAt(document, position) {
  const line = document.lineAt(position.line).text.slice(0, position.character);
  const code = line.split(/[#\\]/)[0];
  const tokens = code.match(/"[^"]*"?|[^\s"]+/g) || [];
  const atNewToken = /\s$/.test(code) || code === '';
  return {
    keyword: tokens[0] ? tokens[0].toLowerCase() : '',
    args: tokens.slice(1),
    argIndex: atNewToken ? tokens.length - 1 : tokens.length - 2, // -1: on the keyword
    inComment: line.includes('#'),
  };
}

const md = (s) => {
  const m = new vscode.MarkdownString(s);
  m.supportHtml = false;
  return m;
};
const code = (s) => '```text\n' + s + '\n```';

function commandHover(cmd) {
  const c = docs.commands[cmd];
  if (!c) return null;
  return md(`**${cmd.toUpperCase()}** — ${c.summary}\n\n${code(c.signature + '\n' + c.detail)}`);
}

function primHover(name) {
  const key = Object.keys(docs.prims).find((k) => k.toLowerCase() === name.toLowerCase());
  if (!key) return null;
  const p = docs.prims[key];
  return md(`**${key}** (${p.kind.toUpperCase()} shipped with ESP)\n\n${p.detail ? code(p.detail) : p.summary}`);
}

// --------------------------------------------------------------------- hover
class Hovers {
  provideHover(document, position) {
    const range = document.getWordRangeAtPosition(position, /[@$:/.]*[A-Za-z_][\w@:]*/);
    if (!range) return null;
    const raw = document.getText(range);
    const word = raw.replace(/^[$/.]+/, '');
    const line = document.lineAt(position.line).text;
    const before = line.slice(0, range.start.character);
    const after = line.slice(range.end.character);

    // keyword at the start of a statement
    if (/^\s*$/.test(before) && docs.commands[word.toLowerCase()]) return new vscode.Hover(commandHover(word.toLowerCase()), range);

    const st = statementAt(document, range.end);
    // UDPRIM <prim>  and  UDPRIM prim <argName>
    if (st.keyword === 'udprim' || st.keyword === 'udparg') {
      if (st.argIndex === 0 || st.args.length === 1) {
        const h = primHover(word);
        if (h) return new vscode.Hover(h, range);
      }
      const prim = (st.args[0] || '').toLowerCase();
      const key = Object.keys(docs.prims).find((k) => k.toLowerCase() === prim);
      const arg = key && docs.prims[key].args.find((a) => a.name.toLowerCase() === word.toLowerCase());
      if (arg) return new vscode.Hover(md(`**${arg.name}** — argument of \`${key}\`\n\n${arg.doc}`), range);
    }
    if (raw.startsWith('@') && docs.atParams[raw]) return new vscode.Hover(md(`**${raw}** — ${docs.atParams[raw]}`), range);
    if (/^\s*\(/.test(after) && docs.functions[word]) {
      const f = docs.functions[word];
      return new vscode.Hover(md(`${code(f.signature)}\n${f.doc}`), range);
    }
    if (before.endsWith('.') && DOT_SUFFIX_DOCS[word]) return new vscode.Hover(md(`**.${word}** — ${DOT_SUFFIX_DOCS[word]}`), range);

    // a parameter: show where it was defined
    const { declarations } = analyze(document.getText());
    const decl = declarations.find((d) => d.name === word);
    if (decl) {
      const text = document.lineAt(decl.line).text.trim();
      return new vscode.Hover(md(`${code(text)}\ndefined on line ${decl.line + 1}`), range);
    }
    return null;
  }
}

// ------------------------------------------------------------ signature help
class Signatures {
  provideSignatureHelp(document, position) {
    const st = statementAt(document, position);
    if (st.argIndex < 0 || st.inComment) return null;
    const sig = signatureOf(st.keyword);
    if (!sig) return null;
    const info = new vscode.SignatureInformation(docs.commands[st.keyword].signature, docs.commands[st.keyword].summary);
    info.parameters = sig.params.map((p) => new vscode.ParameterInformation(p));
    const help = new vscode.SignatureHelp();
    help.signatures = [info];
    help.activeSignature = 0;
    help.activeParameter = Math.min(st.argIndex, sig.params.length - 1);
    return help;
  }
}

// ------------------------------------------------- definitions & outline
class Definitions {
  provideDefinition(document, position) {
    const range = document.getWordRangeAtPosition(position, /[A-Za-z:@][\w@:]*/);
    if (!range) return null;
    const word = document.getText(range);
    const { declarations, stores } = analyze(document.getText());
    const st = statementAt(document, range.end);
    const hits = st.keyword === 'restore' ? stores.filter((s) => s.name === word) : declarations.filter((d) => d.name === word);
    return hits.map((h) => new vscode.Location(document.uri, new vscode.Position(h.line, h.col)));
  }
}

class Symbols {
  provideDocumentSymbols(document) {
    const { declarations, stores } = analyze(document.getText());
    const symbols = [];
    const kinds = {
      despmtr: vscode.SymbolKind.Constant,
      cfgpmtr: vscode.SymbolKind.Constant,
      conpmtr: vscode.SymbolKind.Constant,
      outpmtr: vscode.SymbolKind.Field,
      interface: vscode.SymbolKind.Interface,
    };
    const seen = new Set();
    for (const d of declarations) {
      if (seen.has(d.name)) continue; // SET x ... SET x ... -> one entry
      seen.add(d.name);
      const range = document.lineAt(d.line).range;
      symbols.push(new vscode.SymbolInformation(`${d.name}`, kinds[d.kind] || vscode.SymbolKind.Variable, d.kind.toUpperCase(), new vscode.Location(document.uri, range)));
    }
    for (const s of stores) {
      symbols.push(new vscode.SymbolInformation(`${s.name}`, vscode.SymbolKind.Class, 'STORE', new vscode.Location(document.uri, document.lineAt(s.line).range)));
    }
    // section banner comments: "# ===== WING" or "# ----- wing"
    for (let i = 0; i < document.lineCount; i++) {
      const m = /^#\s*[-=*]{4,}\s*([A-Za-z].*?)\s*[-=*]*\s*$/.exec(document.lineAt(i).text);
      if (m) symbols.push(new vscode.SymbolInformation(m[1], vscode.SymbolKind.Namespace, 'section', new vscode.Location(document.uri, document.lineAt(i).range)));
    }
    return symbols;
  }
}

// ----------------------------------------------------------- run in ESP
async function runEsp(batch) {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.languageId !== LANG) {
    vscode.window.showWarningMessage('Open a .csm file first.');
    return;
  }
  const doc = editor.document;
  if (doc.isUntitled) {
    vscode.window.showWarningMessage('Save the file before opening it in ESP.');
    return;
  }
  await doc.save();
  const root = espRoot();
  const env = path.join(root, 'ESPenv.sh');
  if (!fs.existsSync(env)) {
    const pick = await vscode.window.showErrorMessage(`Could not find ESPenv.sh in "${root}". Set "esp129.espRoot" to your EngSketchPad folder.`, 'Open Settings');
    if (pick) vscode.commands.executeCommand('workbench.action.openSettings', 'esp129.espRoot');
    return;
  }
  const quote = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
  const file = doc.uri.fsPath;
  const name = batch ? 'ESP batch' : 'ESP';
  const terminal = vscode.window.terminals.find((t) => t.name === name) || vscode.window.createTerminal({ name, cwd: path.dirname(file) });
  terminal.show(true);
  terminal.sendText(`cd ${quote(path.dirname(file))} && source ${quote(env)} && serveESP ${quote(path.basename(file))}${batch ? ' -batch' : ''}`);
}

// ----------------------------------------------------------------- activate
function activate(context) {
  const output = vscode.window.createOutputChannel('ESP');
  const viewer = new EspViewer(context, espRoot, output);
  const runBeside = async () => {
    const editor = vscode.window.activeTextEditor;
    const doc = editor && editor.document.languageId === LANG ? editor.document : null;
    if (!doc || !doc.uri.fsPath.toLowerCase().endsWith('.csm') || doc.isUntitled) {
      vscode.window.showWarningMessage('Open a saved .csm file first.');
      return;
    }
    await doc.save();
    await viewer.start(doc);
  };

  context.subscriptions.push(
    vscode.languages.registerHoverProvider(SELECTOR, new Hovers()),
    vscode.languages.registerSignatureHelpProvider(SELECTOR, new Signatures(), ' '),
    vscode.languages.registerDefinitionProvider(SELECTOR, new Definitions()),
    vscode.languages.registerDocumentSymbolProvider(SELECTOR, new Symbols()),
    output,
    { dispose: () => viewer.dispose() },
    vscode.workspace.onDidSaveTextDocument((d) => viewer.onSave(d)),
    vscode.commands.registerCommand('esp129.runBeside', runBeside),
    vscode.commands.registerCommand('esp129.rebuildViewer', () => viewer.rebuild()),
    vscode.commands.registerCommand('esp129._viewerState', () => ({
      httpPort: viewer.httpPort,
      espPort: viewer.espPort,
      file: viewer.file,
      panel: !!viewer.panel,
      lastAlert: viewer.lastAlert,
    })),
    vscode.commands.registerCommand('esp129._viewerSelfTest', (answer) => viewer.selfTest(answer)),
    vscode.commands.registerCommand('esp129.openInEsp', () => runEsp(false)),
    vscode.commands.registerCommand('esp129.buildBatch', () => runEsp(true))
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
