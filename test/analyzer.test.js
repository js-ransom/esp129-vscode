// node --test test/analyzer.test.js
// The analyzer now only feeds Go to Definition and the Outline.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { analyze } = require('../src/analyzer');

const sample = fs.readFileSync(path.join(__dirname, '..', 'samples', 'sample.csm'), 'utf8');

test('finds every parameter definition in the sample', () => {
  const names = analyze(sample).declarations.map((d) => d.name);
  for (const n of ['hole_x', 'length', 'width', 'thick', 'nholes', 'series', 'r_hole', 'mass', 'half_w', 'area0', 'i']) {
    assert.ok(names.includes(n), `${n} missing`);
  }
});

test('finds STORE names with their lines', () => {
  const stores = analyze(sample).stores;
  assert.deepStrictEqual(stores.map((s) => s.name), ['plate']);
  assert.match(sample.split('\n')[stores[0].line], /^STORE\s+plate/);
});

test('PREFIX and continuation lines are understood', () => {
  const text = 'PREFIX wing\nSET :span \\\n   10\nPREFIX .\nEND\n';
  assert.deepStrictEqual(analyze(text).declarations.map((d) => d.name), ['wing:span']);
});
