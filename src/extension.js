// VS Code glue for the OpenCSM analyzer and ESP 1.29 reference data.
'use strict';
const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { analyze, parse, signatureOf, docs } = require('./analyzer');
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

/** Reads the .udc a UDPRIM $primtype refers to (ESP 1.29 filename rules). */
function makeUdcResolver(document) {
  const dir = path.dirname(document.uri.fsPath);
  return (primtype) => {
    let file = null;
    if (primtype.startsWith('$$/')) file = path.join(espRoot(), 'udc', primtype.slice(3));
    else if (primtype.startsWith('$/')) file = path.join(dir, primtype.slice(2));
    else if (primtype.startsWith('/~/')) file = path.join(os.homedir(), primtype.slice(3));
    else if (primtype.startsWith('//')) file = primtype.slice(1);
    else if (primtype.startsWith('/')) file = path.join(dir, primtype.slice(1)); // relative to where serveESP runs
    if (!file) return null;
    for (const f of [file + '.udc', file]) {
      try {
        if (fs.statSync(f).isFile()) return fs.readFileSync(f, 'latin1');
      } catch {
        /* try next */
      }
    }
    return null;
  };
}

/** Upper or lower case, to match the style already used in the file. */
function keywordCase(document) {
  let upper = 0;
  let lower = 0;
  const n = Math.min(document.lineCount, 400);
  for (let i = 0; i < n; i++) {
    const m = /^\s*([A-Za-z]+)\b/.exec(document.lineAt(i).text);
    if (m && docs.commands[m[1].toLowerCase()]) {
      if (m[1] === m[1].toUpperCase()) upper++;
      else if (m[1] === m[1].toLowerCase()) lower++;
    }
  }
  return lower > upper ? (s) => s.toLowerCase() : (s) => s.toUpperCase();
}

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

// --------------------------------------------------------------- diagnostics
const SEVERITY = {
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
  info: vscode.DiagnosticSeverity.Information,
  information: vscode.DiagnosticSeverity.Information,
};

function refreshDiagnostics(document, collection) {
  if (document.languageId !== LANG) return;
  if (!config().get('diagnostics.enabled')) {
    collection.delete(document.uri);
    return;
  }
  const { diagnostics } = analyze(document.getText(), {
    isUdc: document.uri.fsPath.toLowerCase().endsWith('.udc'),
    resolveUdc: document.uri.scheme === 'file' ? makeUdcResolver(document) : undefined,
  });
  const undefinedSeverity = SEVERITY[config().get('diagnostics.undefinedSeverity')] ?? SEVERITY.warning;
  collection.set(
    document.uri,
    diagnostics.map((d) => {
      const range = new vscode.Range(d.line, d.start, d.line, Math.max(d.end, d.start + 1));
      let severity = SEVERITY[d.severity];
      if (/ is not defined\./.test(d.message)) severity = undefinedSeverity;
      const diag = new vscode.Diagnostic(range, d.message, severity);
      diag.source = 'ESP';
      if (d.suggestions.length) diag.code = 'did-you-mean';
      return diag;
    })
  );
}

class QuickFixes {
  provideCodeActions(document, _range, context) {
    const actions = [];
    for (const diag of context.diagnostics) {
      if (diag.source !== 'ESP' || diag.code !== 'did-you-mean') continue;
      const tail = /Did you mean (.*)\?$/.exec(diag.message);
      if (!tail) continue;
      const options = [...tail[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
      options.forEach((opt, i) => {
        const action = new vscode.CodeAction(`Change to '${opt}'`, vscode.CodeActionKind.QuickFix);
        action.edit = new vscode.WorkspaceEdit();
        action.edit.replace(document.uri, diag.range, opt);
        action.diagnostics = [diag];
        action.isPreferred = i === 0;
        actions.push(action);
      });
    }
    return actions;
  }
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

// ---------------------------------------------------------------- completion
class Completions {
  provideCompletionItems(document, position) {
    const st = statementAt(document, position);
    if (st.inComment) return [];
    const kcase = keywordCase(document);
    const items = [];

    // statement keyword
    if (st.argIndex < 0) {
      for (const [cmd, c] of Object.entries(docs.commands)) {
        const item = new vscode.CompletionItem(kcase(cmd), vscode.CompletionItemKind.Keyword);
        item.detail = c.signature;
        item.documentation = md(`${c.summary}\n\n${code(c.detail)}`);
        items.push(item);
      }
      return items;
    }

    // UDPRIM <prim>
    if ((st.keyword === 'udprim' || st.keyword === 'udparg') && st.argIndex === 0) {
      for (const [name, p] of Object.entries(docs.prims)) {
        if (p.kind === 'udc') continue; // UDCs are referenced as $$/name
        const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Module);
        item.detail = `${p.kind.toUpperCase()} shipped with ESP`;
        item.documentation = p.detail ? md(code(p.detail)) : undefined;
        items.push(item);
      }
      for (const [name, p] of Object.entries(docs.prims)) {
        if (p.kind !== 'udc') continue;
        const item = new vscode.CompletionItem(`$$/${name}`, vscode.CompletionItemKind.File);
        item.detail = 'UDC in $ESP_ROOT/udc';
        item.documentation = p.detail ? md(code(p.detail)) : undefined;
        items.push(item);
      }
      return items;
    }
    // UDPRIM prim <argName> value <argName> ...
    if ((st.keyword === 'udprim' || st.keyword === 'udparg') && st.argIndex % 2 === 1) {
      const key = Object.keys(docs.prims).find((k) => k.toLowerCase() === (st.args[0] || '').toLowerCase());
      if (key) {
        for (const a of docs.prims[key].args) {
          const item = new vscode.CompletionItem(a.name, vscode.CompletionItemKind.Property);
          item.detail = a.doc;
          items.push(item);
        }
        return items;
      }
    }

    // expressions: parameters defined above, functions, @-parameters
    const { declarations } = analyze(document.getText());
    const seen = new Set();
    for (const d of declarations) {
      if (d.line >= position.line && !['despmtr', 'cfgpmtr', 'conpmtr', 'outpmtr'].includes(d.kind)) continue;
      if (seen.has(d.name)) continue;
      seen.add(d.name);
      const item = new vscode.CompletionItem(d.name, vscode.CompletionItemKind.Variable);
      item.detail = `${d.kind.toUpperCase()} · line ${d.line + 1}`;
      item.sortText = '0' + d.name;
      items.push(item);
    }
    for (const [name, f] of Object.entries(docs.functions)) {
      const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Function);
      item.detail = f.signature;
      item.documentation = f.doc;
      item.insertText = new vscode.SnippetString(`${name}($0)`);
      item.sortText = '1' + name;
      items.push(item);
    }
    for (const [name, doc] of Object.entries(docs.atParams)) {
      const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Constant);
      item.detail = doc;
      item.sortText = '2' + name;
      items.push(item);
    }
    return items;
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
  const collection = vscode.languages.createDiagnosticCollection('esp');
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
  const timers = new Map();
  const schedule = (doc) => {
    if (doc.languageId !== LANG) return;
    clearTimeout(timers.get(doc.uri.toString()));
    timers.set(doc.uri.toString(), setTimeout(() => refreshDiagnostics(doc, collection), 250));
  };

  context.subscriptions.push(
    collection,
    vscode.workspace.onDidOpenTextDocument((d) => refreshDiagnostics(d, collection)),
    vscode.workspace.onDidChangeTextDocument((e) => schedule(e.document)),
    vscode.workspace.onDidCloseTextDocument((d) => collection.delete(d.uri)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('esp129')) vscode.workspace.textDocuments.forEach((d) => refreshDiagnostics(d, collection));
    }),
    vscode.languages.registerCodeActionsProvider(SELECTOR, new QuickFixes(), { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
    vscode.languages.registerHoverProvider(SELECTOR, new Hovers()),
    vscode.languages.registerCompletionItemProvider(SELECTOR, new Completions(), ' ', '@', '/'),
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
  vscode.workspace.textDocuments.forEach((d) => refreshDiagnostics(d, collection));
}

function deactivate() {}

module.exports = { activate, deactivate, _internals: { parse } };
