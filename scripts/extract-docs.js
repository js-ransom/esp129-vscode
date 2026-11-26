#!/usr/bin/env node
// Pulls command, UDP/UDF/UDC, function and @-parameter reference text out of
// ESP's own help page (ESP/ESP-help.html, itself generated from OpenCSM.h) and
// writes data/esp-docs.json, which the extension uses for hovers & completions.
//
//   node scripts/extract-docs.js [ESP_ROOT]
//
// ESP_ROOT defaults to $ESP_ROOT, then ~/ESP129/EngSketchPad.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const espRoot =
  process.argv[2] || process.env.ESP_ROOT || path.join(os.homedir(), 'ESP129', 'EngSketchPad');
const helpFile = path.join(espRoot, 'ESP', 'ESP-help.html');
const html = fs.readFileSync(helpFile, 'latin1');

const unescape = (s) =>
  s
    .replace(/<\/?[a-zA-Z][^<>\n]*>/g, '') // real tags only: the help text has raw '<=' and '>0'
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');

// Split the page into <h3 id="..."> sections.
const sections = {};
const h3 = /<h3 id="([^"]+)">/g;
const marks = [];
let m;
while ((m = h3.exec(html))) marks.push({ id: m[1], at: m.index });
marks.forEach((mk, i) => {
  const body = html.slice(mk.at, i + 1 < marks.length ? marks[i + 1].at : html.length);
  sections[mk.id] = body;
});

const firstPre = (body) => {
  const p = /<pre>([\s\S]*?)<\/pre>/.exec(body);
  return p ? unescape(p[1]).replace(/^\n+/, '').replace(/\s+$/, '') : null;
};

const version = (() => {
  try {
    const readme = fs.readFileSync(path.join(espRoot, 'README.txt'), 'latin1');
    const v = /Rev\s+([\d.]+)/.exec(readme);
    return v ? v[1] : 'unknown';
  } catch {
    return 'unknown';
  }
})();

// ---------------------------------------------------------------- commands
const commands = {};
for (const [id, body] of Object.entries(sections)) {
  if (!/^[a-z]+$/.test(id)) continue; // command sections have bare lowercase ids
  const pre = firstPre(body);
  if (!pre) continue;
  const lines = pre.split('\n');
  const signature = lines[0].trim().replace(/\s+/g, ' ');
  const detail = lines
    .slice(1)
    .map((l) => l.replace(/^ {10}/, ''))
    .join('\n')
    .trim();
  const use = /use:\s+([\s\S]*?)\n\s*pops:/.exec(pre);
  commands[id] = {
    signature,
    summary: use ? use[1].replace(/\s+/g, ' ').trim() : '',
    detail,
  };
}

// ---------------------------------------------------------- udp / udf / udc
const prims = {};
for (const [id, body] of Object.entries(sections)) {
  const k = /^(.+)_(udp|udf|udc)$/.exec(id);
  if (!k) continue;
  const [, name, kind] = k;
  const pre = firstPre(body);
  const args = [];
  if (pre) {
    const lines = pre.split('\n');
    let inInputs = false;
    for (const line of lines) {
      if (/input arguments/i.test(line)) {
        inInputs = true;
        continue;
      }
      if (inInputs && /^\s*(output arguments|usage|notes?):?/i.test(line)) break;
      if (!inInputs) continue;
      const a = /^\s{6,}([A-Za-z_][\w]*)(\[\])?\s{2,}(.*)$/.exec(line);
      if (a && !a[2] && !args.some((x) => x.name === a[1])) {
        args.push({ name: a[1], doc: a[3].trim() });
      }
    }
  }
  // the first <pre> line for udc's is often a usage comment; keep whole text
  prims[name] = {
    kind,
    summary: pre ? '' : 'See ESP help (no inline reference shipped).',
    args,
    detail: pre || '',
  };
}

// ------------------------------------------------- functions & @-parameters
const funcs = {};
const atParams = {};
const exprPre = firstPre(sections['sec5.12'] || '') || '';
{
  let cur = null;
  let pending = null; // signature split over two lines, e.g. turnang(...,\n dbc,xc,yc)
  for (const line of exprPre.split('\n')) {
    const split = /^ {4}([A-Za-z][A-Za-z0-9]*)\((.*),\.\.\.$/.exec(line);
    if (split) {
      pending = { name: split[1], head: `${split[1]}(${split[2]},` };
      continue;
    }
    if (pending) {
      const rest = /^\s+(\S+\))\s+(.*)$/.exec(line);
      cur = pending.name;
      funcs[cur] = { signature: pending.head + (rest ? rest[1] : ')'), doc: rest ? rest[2].trim() : '' };
      pending = null;
      continue;
    }
    const f = /^ {4}([A-Za-z][A-Za-z0-9]*)\(([^)]*)\)\s+(.*)$/.exec(line);
    if (f && f[1] !== 'func') {
      cur = f[1];
      const sig = line.trim().split(/\s{2,}/)[0];
      if (!funcs[cur]) funcs[cur] = { signature: sig, doc: f[3].trim() };
      else funcs[cur].doc += `; ${sig}: ${f[3].trim()}`; // path($pwd), path($csm), ...
      continue;
    }
    if (cur && /^ {5,}\S/.test(line)) {
      funcs[cur].doc += ' ' + line.trim();
    } else {
      cur = null;
    }
  }
}
const pmtrPre = (sections['sec5.11'] || '').match(/<pre>[\s\S]*?<\/pre>/g) || [];
for (const block of pmtrPre) {
  let last = null;
  for (const line of unescape(block).split('\n')) {
    // "    @xcg      x    x    x    x   location of center of gravity"
    const p = /^\s+(@[A-Za-z]+)\s+((?:[-x*0-9]{1,2}\s+){0,4})(.*)$/.exec(line);
    if (p) {
      last = atParams[p[1]] === undefined ? p[1] : null;
      if (last) atParams[last] = p[3].trim();
    } else if (last && /^\s{20,}\S/.test(line)) {
      atParams[last] = `${atParams[last]} ${line.trim()}`.trim();
    } else {
      last = null;
    }
  }
}
// rows like "@ycg x x x x" have no text of their own: they share the row above's
{
  let prev = '';
  for (const k of Object.keys(atParams)) {
    if (/^[-x*0-9]{0,2}$/.test(atParams[k])) atParams[k] = prev;
    else prev = atParams[k];
  }
}

const out = {
  source: `ESP ${version} — extracted from ESP/ESP-help.html (OpenCSM.h), LGPL-2.1`,
  commands,
  prims,
  functions: funcs,
  atParams,
};
const dest = path.join(__dirname, '..', 'data', 'esp-docs.json');
fs.writeFileSync(dest, JSON.stringify(out, null, 1) + '\n');
console.log(
  `wrote ${path.relative(process.cwd(), dest)}: ${Object.keys(commands).length} commands, ` +
    `${Object.keys(prims).length} udp/udf/udc, ${Object.keys(funcs).length} functions, ` +
    `${Object.keys(atParams).length} @-params (ESP ${version})`
);
