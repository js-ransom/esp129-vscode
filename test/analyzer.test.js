// node --test test/analyzer.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { analyze, suggest } = require('../src/analyzer');

const sample = (f) => fs.readFileSync(path.join(__dirname, '..', 'samples', f), 'utf8');
const lineOf = (text, needle) => text.split('\n').findIndex((l) => l.includes(needle));

test('the showcase sample (which builds in ESP 1.29) has no findings', () => {
  assert.deepStrictEqual(analyze(sample('sample.csm')).diagnostics, []);
});

test('every planted mistake is found, with the right suggestion', () => {
  const text = sample('mistakes.csm');
  const diags = analyze(text).diagnostics;
  const expect = [
    ['Box       0', 'BOX'],
    ['TRANSLAT  0', 'TRANSLATE'],
    ['spna*chord', 'span'],
    ['span^2/aera', 'area'],
    ['sqr(span)', 'sqrt'],
    ['@volum', '@volume'],
    ['span.siz', 'size'],
    ['CYLINDER  0', null],
    ['nacca', 'naca'],
    ['naca   thicknes', 'thickness'],
    ['\\  extrude up', '#'],
    ['RESTORE   wingg', 'wing'],
    ['ENDIF', null],
  ];
  for (const [needle, fix] of expect) {
    const line = lineOf(text, needle);
    const hit = diags.find((d) => d.line === line);
    assert.ok(hit, `nothing reported on line ${line + 1} (${needle})`);
    if (fix) assert.ok(hit.suggestions.includes(fix), `line ${line + 1}: expected '${fix}' in ${JSON.stringify(hit.suggestions)}`);
  }
  // the squiggle covers just the misspelt word
  const spna = diags.find((d) => d.message.includes("'spna'"));
  const l = text.split('\n')[spna.line];
  assert.strictEqual(l.slice(spna.start, spna.end), 'spna');
});

test('parameters defined later, PREFIX and inline data are understood', () => {
  const text = [
    'SET       a   b+1          # b is SET below: info, not a warning',
    'SET       b   2',
    'PREFIX    wing',
    'SET       :span  10',
    'SET       c   wing:span+:span',
    'PREFIX    .',
    'UDPRIM    editAttr  filename <<',
    '   FACE HAS tagType=upper',
    '   SET      capsGroup=skin',
    '>>',
    'END',
  ].join('\n');
  const diags = analyze(text).diagnostics;
  assert.strictEqual(diags.length, 1, JSON.stringify(diags));
  assert.strictEqual(diags[0].severity, 'info');
});

test('a backslash inside quotes still continues the line', () => {
  const text = 'DESPMTR   xs   "0.1; 0.2;\\\n                0.3; 0.4;"\nSET y xs.size\nEND\n';
  assert.deepStrictEqual(analyze(text).diagnostics, []);
});

test('.udc rules', () => {
  const udc = 'INTERFACE  len  in  1\nDESPMTR    x  1\nBOX 0 0 0 len len len\nEND\n';
  const msgs = analyze(udc, { isUdc: true }).diagnostics.map((d) => d.message);
  assert.ok(msgs.some((m) => m.includes('DESPMTR is not allowed in a .udc')));
  const csm = 'INTERFACE  len  in  1\nEND\n';
  assert.ok(analyze(csm).diagnostics.some((d) => d.message.includes('only allowed in a .udc')));
});

test('suggest() ranks close matches and handles transpositions', () => {
  assert.deepStrictEqual(suggest('spna', ['span', 'spar', 'chord']).slice(0, 1), ['span']);
  assert.deepStrictEqual(suggest('zzzzzz', ['span']), []);
});
