#!/usr/bin/env node
// Renders a file to HTML with the grammar + an ESP theme, for eyeballing the
// colours without opening VS Code.
//   node scripts/render-preview.js samples/sample.csm dark > preview.html
'use strict';
const fs = require('fs');
const path = require('path');
const vsctm = require('vscode-textmate');
const oniguruma = require('vscode-oniguruma');

const [file, variant = 'dark'] = process.argv.slice(2);
const theme = require(path.join(__dirname, '..', 'themes', `esp-${variant}-color-theme.json`));
const wasm = fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm')).buffer;
const onigLib = oniguruma.loadWASM(wasm).then(() => ({
  createOnigScanner: (p) => new oniguruma.OnigScanner(p),
  createOnigString: (s) => new oniguruma.OnigString(s),
}));
const registry = new vsctm.Registry({
  onigLib,
  loadGrammar: async () =>
    vsctm.parseRawGrammar(fs.readFileSync(path.join(__dirname, '..', 'syntaxes', 'opencsm.tmLanguage.json'), 'utf8'), 'x.json'),
});
registry.setTheme({ name: theme.name, settings: [{ settings: { foreground: theme.colors['editor.foreground'], background: theme.colors['editor.background'] } }, ...theme.tokenColors] });
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

(async () => {
  const grammar = await registry.loadGrammar('source.csm');
  const colors = registry.getColorMap();
  let state = vsctm.INITIAL;
  const out = fs.readFileSync(file, 'utf8').split(/\r?\n/).map((line, i) => {
    const r = grammar.tokenizeLine2(line, state);
    state = r.ruleStack;
    let html = '';
    for (let k = 0; k < r.tokens.length; k += 2) {
      const start = r.tokens[k];
      const end = k + 2 < r.tokens.length ? r.tokens[k + 2] : line.length;
      const meta = r.tokens[k + 1];
      const fg = colors[(meta & 0x00ff8000) >>> 15]; // foreground id (TextMate token metadata)
      const fs_ = (meta & 0x00007800) >>> 11; // 1 italic, 2 bold, 4 underline, 8 strikethrough
      const style = [`color:${fg}`, fs_ & 1 ? 'font-style:italic' : '', fs_ & 2 ? 'font-weight:bold' : '', fs_ & 4 ? 'text-decoration:underline' : '', fs_ & 8 ? 'text-decoration:line-through' : ''].filter(Boolean).join(';');
      html += `<span style="${style}">${esc(line.slice(start, end))}</span>`;
    }
    return `<span class="ln">${i + 1}</span>${html}`;
  });
  process.stdout.write(`<!doctype html><meta charset="utf-8"><title>${path.basename(file)} — ${theme.name}</title>
<style>body{margin:0;background:${theme.colors['editor.background']}}pre{font:13px/1.55 Menlo,monospace;padding:16px;margin:0;color:${theme.colors['editor.foreground']}}
.ln{display:inline-block;width:3ch;margin-right:2ch;text-align:right;color:${theme.colors['editorLineNumber.foreground']}}</style>
<pre>${out.join('\n')}</pre>\n`);
})();
