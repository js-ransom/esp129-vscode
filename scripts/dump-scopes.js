#!/usr/bin/env node
// Prints the TextMate scopes the grammar assigns to each token of a file.
//   node scripts/dump-scopes.js samples/sample.csm [fromLine] [toLine]
'use strict';
const fs = require('fs');
const path = require('path');
const vsctm = require('vscode-textmate');
const oniguruma = require('vscode-oniguruma');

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

(async () => {
  const [file, from = 1, to = Infinity] = process.argv.slice(2);
  const grammar = await registry.loadGrammar('source.csm');
  let state = vsctm.INITIAL;
  fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
    const r = grammar.tokenizeLine(line, state);
    state = r.ruleStack;
    if (i + 1 < +from || i + 1 > +to) return;
    const parts = r.tokens
      .filter((t) => line.slice(t.startIndex, t.endIndex).trim())
      .map((t) => `${JSON.stringify(line.slice(t.startIndex, t.endIndex))}=${t.scopes.slice(1).map((s) => s.replace(/\.csm$/, '')).join('>') || '-'}`);
    console.log(`${String(i + 1).padStart(3)}| ${parts.join('  ')}`);
  });
})();
