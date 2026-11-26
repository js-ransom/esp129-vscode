#!/usr/bin/env node
// Generates themes/esp-dark-color-theme.json and esp-light-color-theme.json
// from one table, so both themes colour the same OpenCSM scopes the same way.
//
//   node scripts/build-themes.js
'use strict';
const fs = require('fs');
const path = require('path');

// role -> [dark, light, fontStyle]
const P = {
  fg: ['#D4D9E1', '#2B2F36'],
  comment: ['#6C7889', '#858B94', 'italic'],
  ignored: ['#4E5562', '#B0B4BA', 'italic strikethrough'],
  flow: ['#C792EA', '#8B3FB8', 'bold'], // IFTHEN PATBEG CATBEG ...
  decl: ['#E5C07B', '#9A6700', 'bold'], // DESPMTR SET CFGPMTR ...
  defName: ['#FFD580', '#B35900'], // the name being defined
  primitive: ['#61AFEF', '#1F5FBF', 'bold'], // BOX CYLINDER UDPRIM ...
  grown: ['#56B6C2', '#00808A', 'bold'], // EXTRUDE RULE BLEND ...
  boolean: ['#FF6B81', '#C8102E', 'bold'], // UNION SUBTRACT ...
  transform: ['#98C379', '#2E7D32'], // TRANSLATE ROTATEX SCALE ...
  sketch: ['#B5CEA8', '#5B7C1F'], // SKBEG LINSEG CIRARC ...
  stack: ['#D7BA7D', '#A0522D'], // MARK STORE RESTORE GROUP
  misc: ['#A9B7C6', '#4B5563'], // ATTRIBUTE SELECT MESSAGE ...
  label: ['#D7BA7D', '#A0522D', 'italic'], // STORE name
  udp: ['#61AFEF', '#1F5FBF', 'italic'], // naca, ellipse, $$/wing
  argName: ['#8FA1B3', '#5A6B85', 'italic'], // UDPRIM naca thickness ...
  attrName: ['#E5C07B', '#9A6700', 'italic'],
  string: ['#ECC48D', '#A31515'],
  number: ['#F78C6C', '#098658'],
  atParam: ['#FF79C6', '#D6336C'],
  builtin: ['#7FDBCA', '#795E26'], // sqrt( sind( ...
  property: ['#7FDBCA', '#795E26', 'italic'], // .size .nrow
  operator: ['#89DDFF', '#0F6CBD'],
  logic: ['#C792EA', '#8B3FB8', 'bold'], // GT EQ AND OR
  invalid: ['#FF5370', '#D50000', 'underline'],
  selectType: ['#C3E88D', '#2E7D32', 'italic'],
};

const rules = [
  ['comment', ['comment', 'punctuation.definition.comment']],
  ['ignored', ['comment.block.ignored-after-end.csm']],
  ['flow', ['keyword.control', 'keyword.control.end.csm', 'punctuation.separator.continuation.line.csm']],
  ['decl', ['storage.type', 'storage.type.parameter.csm']],
  ['defName', ['variable.other.definition.csm', 'entity.name.variable']],
  ['primitive', ['support.function.primitive.csm']],
  ['grown', ['support.function.grown.csm', 'support.function.applied.csm']],
  ['boolean', ['support.function.boolean.csm']],
  ['transform', ['support.function.transform.csm']],
  ['sketch', ['support.function.sketch.csm']],
  ['stack', ['keyword.other.stack.csm']],
  ['misc', ['keyword.other.misc.csm']],
  ['label', ['entity.name.label']],
  ['udp', ['entity.name.type', 'entity.name.class']],
  ['argName', ['variable.parameter']],
  ['attrName', ['entity.other.attribute-name']],
  ['string', ['string', 'punctuation.definition.string']],
  ['number', ['constant.numeric', 'constant.language']],
  ['atParam', ['variable.language', 'constant.character.escape']],
  ['builtin', ['support.function.builtin', 'entity.name.function', 'support.function']],
  ['property', ['support.variable.property', 'variable.other.property']],
  ['operator', ['keyword.operator', 'punctuation.definition.group', 'punctuation.section.brackets']],
  ['logic', ['keyword.operator.comparison.csm', 'keyword.operator.logical.csm', 'keyword']],
  ['invalid', ['invalid', 'invalid.illegal']],
  ['selectType', ['constant.language.select-type.csm']],
];

const ui = {
  dark: {
    'editor.background': '#1A1D24',
    'editor.foreground': P.fg[0],
    'editor.lineHighlightBackground': '#232832',
    'editor.selectionBackground': '#3A4558',
    'editor.inactiveSelectionBackground': '#2E3542',
    'editorCursor.foreground': '#FFCC66',
    'editorLineNumber.foreground': '#4B5363',
    'editorLineNumber.activeForeground': '#AAB2BF',
    'editorIndentGuide.background1': '#2A303B',
    'editorIndentGuide.activeBackground1': '#4B5363',
    'editorBracketMatch.background': '#3A455880',
    'editorBracketMatch.border': '#89DDFF80',
    'editorError.foreground': '#FF5370',
    'editorWarning.foreground': '#FFCB6B',
    'editorInfo.foreground': '#82AAFF',
    'editorGutter.background': '#1A1D24',
    'sideBar.background': '#16191F',
    'sideBar.foreground': '#AAB2BF',
    'activityBar.background': '#14171C',
    'activityBar.foreground': '#D4D9E1',
    'statusBar.background': '#14171C',
    'statusBar.foreground': '#AAB2BF',
    'titleBar.activeBackground': '#14171C',
    'tab.activeBackground': '#1A1D24',
    'tab.inactiveBackground': '#16191F',
    'tab.activeBorderTop': '#61AFEF',
    'editorGroupHeader.tabsBackground': '#16191F',
    'panel.background': '#16191F',
    'terminal.background': '#16191F',
    'focusBorder': '#61AFEF80',
  },
  light: {
    'editor.background': '#FBFBF8',
    'editor.foreground': P.fg[1],
    'editor.lineHighlightBackground': '#F0F1EC',
    'editor.selectionBackground': '#CFE3FF',
    'editor.inactiveSelectionBackground': '#E3ECF8',
    'editorCursor.foreground': '#1F5FBF',
    'editorLineNumber.foreground': '#B4B8BE',
    'editorLineNumber.activeForeground': '#4B5563',
    'editorIndentGuide.background1': '#E6E7E2',
    'editorIndentGuide.activeBackground1': '#B4B8BE',
    'editorBracketMatch.background': '#CFE3FF80',
    'editorBracketMatch.border': '#0F6CBD80',
    'editorError.foreground': '#D50000',
    'editorWarning.foreground': '#B26A00',
    'editorInfo.foreground': '#1F5FBF',
    'editorGutter.background': '#FBFBF8',
    'sideBar.background': '#F3F3EF',
    'activityBar.background': '#ECECE7',
    'activityBar.foreground': '#2B2F36',
    'statusBar.background': '#ECECE7',
    'statusBar.foreground': '#4B5563',
    'titleBar.activeBackground': '#ECECE7',
    'tab.activeBackground': '#FBFBF8',
    'tab.inactiveBackground': '#F3F3EF',
    'tab.activeBorderTop': '#1F5FBF',
    'editorGroupHeader.tabsBackground': '#F3F3EF',
    'panel.background': '#F3F3EF',
    'terminal.background': '#F3F3EF',
    'focusBorder': '#1F5FBF80',
  },
};

for (const [variant, idx, type] of [['dark', 0, 'dark'], ['light', 1, 'light']]) {
  const theme = {
    $schema: 'vscode://schemas/color-theme',
    name: `ESP ${variant[0].toUpperCase()}${variant.slice(1)}`,
    type,
    semanticHighlighting: false,
    colors: ui[variant],
    tokenColors: rules.map(([role, scope]) => {
      const [dark, light, fontStyle] = P[role];
      const settings = { foreground: idx === 0 ? dark : light };
      if (fontStyle) settings.fontStyle = fontStyle;
      return { name: role, scope, settings };
    }),
  };
  const dest = path.join(__dirname, '..', 'themes', `esp-${variant}-color-theme.json`);
  fs.writeFileSync(dest, JSON.stringify(theme, null, 2) + '\n');
  console.log(`wrote ${path.relative(process.cwd(), dest)}`);
}
