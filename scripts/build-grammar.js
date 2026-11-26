#!/usr/bin/env node
// Generates syntaxes/opencsm.tmLanguage.json from the keyword tables below.
// OpenCSM keywords are either all-lowercase or all-UPPERCASE ("Box" is an
// error in ESP), so each keyword is emitted as `box|BOX` and anything else at
// the start of a statement is marked invalid.
//
//   node scripts/build-grammar.js
'use strict';
const fs = require('fs');
const path = require('path');

// Grouped like section 5.4 of the ESP help ("Valid CSM statements").
const CATEGORIES = {
  'keyword.control.flow.csm': [
    'ifthen', 'elseif', 'else', 'endif', 'patbeg', 'patbreak', 'patend',
    'catbeg', 'catend', 'throw', 'macbeg', 'macend', 'recall',
  ],
  'keyword.control.solver.csm': ['solbeg', 'solcon', 'solend', 'optbeg', 'optend'],
  'storage.type.parameter.csm': [
    'despmtr', 'cfgpmtr', 'conpmtr', 'outpmtr', 'lbound', 'ubound', 'dimension', 'set', 'interface',
  ],
  'support.function.primitive.csm': [
    'box', 'sphere', 'cone', 'cylinder', 'torus', 'import', 'udprim', 'udparg', 'point',
  ],
  'support.function.grown.csm': ['extrude', 'revolve', 'rule', 'blend', 'loft', 'sweep'],
  'support.function.applied.csm': ['fillet', 'chamfer', 'hollow'],
  'support.function.boolean.csm': [
    'union', 'subtract', 'intersect', 'join', 'combine', 'connect', 'extract', 'elevate',
  ],
  'support.function.transform.csm': [
    'translate', 'rotatex', 'rotatey', 'rotatez', 'scale', 'mirror', 'applycsys', 'reorder',
  ],
  'support.function.sketch.csm': [
    'skbeg', 'skvar', 'skcon', 'linseg', 'cirarc', 'arc', 'spline', 'sslope', 'bezier', 'skend',
  ],
  'keyword.other.stack.csm': ['mark', 'group', 'store', 'restore'],
  'keyword.other.misc.csm': [
    'attribute', 'name', 'csystem', 'select', 'getattr', 'evaluate', 'dump', 'message',
    'assert', 'project', 'special', 'prefix',
  ],
};
// `end` is handled separately (everything after it is ignored by OpenCSM).

const FUNCTIONS = [
  'pi', 'min', 'max', 'sqrt', 'abs', 'int', 'nint', 'ceil', 'floor', 'mod', 'sign', 'exp',
  'log', 'log10', 'sin', 'sind', 'asin', 'asind', 'cos', 'cosd', 'acos', 'acosd', 'tan', 'tand',
  'atan', 'atand', 'atan2', 'atan2d', 'hypot', 'hypot3', 'incline', 'Xcent', 'Ycent', 'Xmidl',
  'Ymidl', 'seglen', 'radius', 'sweep', 'turnang', 'dip', 'smallang', 'val2str', 'str2val',
  'findstr', 'slice', 'token', 'strlen', 'filename', 'path', 'prefix', 'ifzero', 'ifpos',
  'ifneg', 'ifmatch', 'ifnan',
];
const DOT_SUFFIXES = ['nrow', 'ncol', 'size', 'sum', 'norm', 'min', 'max', 'dot'];
const SELECT_TYPES = [
  'body', 'face', 'edge', 'node', 'loop', 'add', 'sub', 'not', 'sort', 'flip',
];

// ---------------------------------------------------------------- sanity
const docs = require('../data/esp-docs.json');
const categorised = new Set([].concat(...Object.values(CATEGORIES), 'end'));
const missing = Object.keys(docs.commands).filter((c) => !categorised.has(c));
if (missing.length) throw new Error(`commands with no category: ${missing.join(', ')}`);
const missingFns = Object.keys(docs.functions).filter((f) => !FUNCTIONS.includes(f));
if (missingFns.length) throw new Error(`functions not in grammar: ${missingFns.join(', ')}`);

const both = (words) => words.map((w) => `${w}|${w.toUpperCase()}`).join('|');
const kw = (words) => `^\\s*(${both(words)})\\b`;
const NAME = '\\$?[A-Za-z:@][\\w:@]*';

// Every statement is a begin/end region so a "\" continuation line stays
// inside the statement it continues.
const statement = (begin, beginCaptures, extra = []) => ({
  begin,
  beginCaptures,
  end: '$',
  patterns: [{ include: '#continuation' }, { include: '#comment' }, ...extra, { include: '#expression' }],
});

const defs = ['despmtr', 'cfgpmtr', 'conpmtr', 'outpmtr', 'lbound', 'ubound', 'dimension', 'set', 'interface', 'getattr', 'patbeg'];
const flowDefs = ['getattr', 'patbeg'];
const conditionals = ['ifthen', 'elseif', 'patbreak', 'assert'];
const special = new Set([...defs, ...conditionals, 'udprim', 'udparg', 'store', 'restore', 'attribute', 'select', 'name', 'csystem', 'applycsys']);

const categoryOf = (w) => Object.keys(CATEGORIES).find((k) => CATEGORIES[k].includes(w));

const grammar = {
  $schema: 'https://raw.githubusercontent.com/martinring/tmlanguage/master/tmlanguage.json',
  name: 'OpenCSM',
  scopeName: 'source.csm',
  fileTypes: ['csm', 'udc'],
  patterns: [
    { include: '#comment' },
    { include: '#end-of-model' },
    { include: '#statements' },
    { include: '#unknown-statement' },
    { include: '#expression' },
  ],
  repository: {
    comment: {
      patterns: [
        {
          match: '(#).*$',
          name: 'comment.line.number-sign.csm',
          captures: { 1: { name: 'punctuation.definition.comment.csm' } },
        },
      ],
    },
    continuation: {
      // "\" drops the rest of the line and glues the next line on
      begin: '(\\\\)(.*)$',
      beginCaptures: {
        1: { name: 'punctuation.separator.continuation.line.csm' },
        2: { name: 'comment.line.continuation.csm' },
      },
      end: '^',
    },
    'end-of-model': {
      begin: kw(['end']),
      beginCaptures: { 1: { name: 'keyword.control.end.csm' } },
      end: '(?!)',
      contentName: 'comment.block.ignored-after-end.csm',
    },
    statements: {
      patterns: [
        // DESPMTR span 17.0   SET ytip span/2   PATBEG i 4 ...
        ...defs.map((w) =>
          statement(`${kw([w])}(?:\\s+(${NAME}))?`, {
            1: { name: flowDefs.includes(w) ? categoryOf(w) : 'storage.type.parameter.csm' },
            2: { name: 'variable.other.definition.csm' },
          })
        ),
        // IFTHEN a GT b AND c EQ d
        statement(
          kw(conditionals),
          { 1: { name: 'keyword.control.conditional.csm' } },
          [
            { match: '(?<![\\w@:])\\$?(eq|ne|lt|le|gt|ge|EQ|NE|LT|LE|GT|GE)\\b', name: 'keyword.operator.comparison.csm' },
            { match: '(?<![\\w@:])\\$?(and|or|xor|AND|OR|XOR)\\b', name: 'keyword.operator.logical.csm' },
          ]
        ),
        // UDPRIM naca thickness 0.12 camber camber
        statement(
          `${kw(['udprim', 'udparg'])}(?:\\s+("[^"]*"|[^\\s#\\\\]+))?`,
          {
            1: { name: 'support.function.primitive.csm' },
            2: { name: 'entity.name.type.udp.csm' },
          },
          [
            {
              // UDPRIM editAttr filename <<  ...inline file...  >>
              begin: '<<',
              beginCaptures: { 0: { name: 'punctuation.definition.inline-data.begin.csm' } },
              end: '^\\s*(>>)',
              endCaptures: { 1: { name: 'punctuation.definition.inline-data.end.csm' } },
              contentName: 'string.unquoted.inline-data.csm',
            },
            {
              match: '(?<=\\s)([A-Za-z_][\\w]*)(?:\\s+(?!<<)("[^"]*"|[^\\s#\\\\]+))?',
              captures: {
                1: { name: 'variable.parameter.argument.csm' },
                2: { patterns: [{ include: '#expression' }] },
              },
            },
          ]
        ),
        // STORE wing   RESTORE wing   RESTORE ..
        statement(`${kw(['store', 'restore'])}(?:\\s+(\\.\\.\\.?|${NAME}))?`, {
          1: { name: 'keyword.other.stack.csm' },
          2: { name: 'entity.name.label.body.csm' },
        }),
        // ATTRIBUTE _color $red
        statement(`${kw(['attribute'])}(?:\\s+(${NAME}|_\\w*))?`, {
          1: { name: 'keyword.other.misc.csm' },
          2: { name: 'entity.other.attribute-name.csm' },
        }),
        // NAME, CSYSTEM, APPLYCSYS take a name first
        statement(`${kw(['name', 'csystem', 'applycsys'])}(?:\\s+(${NAME}))?`, {
          1: { name: 'keyword.other.misc.csm' },
          2: { name: 'entity.name.label.csm' },
        }),
        // SELECT face 3
        statement(`${kw(['select'])}(?:\\s+(\\$?(?:${both(SELECT_TYPES)})\\b))?`, {
          1: { name: 'keyword.other.misc.csm' },
          2: { name: 'constant.language.select-type.csm' },
        }),
        // everything else, one rule per category
        ...Object.entries(CATEGORIES)
          .map(([scope, words]) => [scope, words.filter((w) => !special.has(w))])
          .filter(([, words]) => words.length)
          .map(([scope, words]) => statement(kw(words), { 1: { name: scope } })),
      ],
    },
    'unknown-statement': {
      // Mixed-case or misspelt commands are an error in OpenCSM
      match: '^\\s*([A-Za-z][\\w]*)',
      captures: { 1: { name: 'invalid.illegal.unknown-statement.csm' } },
    },
    expression: {
      patterns: [
        { include: '#comment' },
        {
          // "a + b" lets an argument contain spaces
          begin: '"',
          beginCaptures: { 0: { name: 'punctuation.definition.group.begin.csm' } },
          end: '"|$',
          endCaptures: { 0: { name: 'punctuation.definition.group.end.csm' } },
          name: 'meta.group.quoted.csm',
          patterns: [{ include: '#continuation' }, { include: '#expression-core' }],
        },
        { include: '#expression-core' },
      ],
    },
    'expression-core': {
      patterns: [
        {
          // $"a string with spaces"
          begin: '\\$"',
          beginCaptures: { 0: { name: 'punctuation.definition.string.begin.csm' } },
          end: '"|$',
          endCaptures: { 0: { name: 'punctuation.definition.string.end.csm' } },
          name: 'string.quoted.double.csm',
          patterns: [{ include: '#continuation' }],
        },
        {
          // $name, $$/wing, $red  (escapes: '+ ', ')
          begin: '\\$',
          beginCaptures: { 0: { name: 'punctuation.definition.string.begin.csm' } },
          end: '(?=[\\s,+)#"\\\\]|$)',
          name: 'string.unquoted.dollar.csm',
          patterns: [{ match: "'[,+)]", name: 'constant.character.escape.csm' }],
        },
        { match: '@[A-Za-z][\\w@:]*', name: 'variable.language.at-parameter.csm' },
        {
          match: `\\b(${FUNCTIONS.join('|')})\\s*(?=\\()`,
          captures: { 1: { name: 'support.function.builtin.csm' } },
        },
        {
          match: `(?<=[\\w\\]@:])(\\.)(${DOT_SUFFIXES.join('|')})\\b`,
          captures: {
            1: { name: 'punctuation.accessor.csm' },
            2: { name: 'support.variable.property.csm' },
          },
        },
        {
          match: '(?<![\\w@:.$])(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?',
          name: 'constant.numeric.csm',
        },
        { match: '[-+*/^]', name: 'keyword.operator.arithmetic.csm' },
        { match: ';', name: 'punctuation.separator.multivalue.csm' },
        { match: ',', name: 'punctuation.separator.comma.csm' },
        { match: '[\\[\\]]', name: 'punctuation.section.brackets.csm' },
        { match: '[()]', name: 'punctuation.section.parens.csm' },
        { match: '[A-Za-z:][\\w@:]*', name: 'variable.other.csm' },
      ],
    },
  },
};

const dest = path.join(__dirname, '..', 'syntaxes', 'opencsm.tmLanguage.json');
fs.writeFileSync(dest, JSON.stringify(grammar, null, 2) + '\n');
console.log(`wrote ${path.relative(process.cwd(), dest)}`);
