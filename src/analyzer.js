// Static checks for OpenCSM (.csm / .udc) files. Pure JS, no `vscode` import,
// so it can be unit-tested with plain node (see test/analyzer.test.js).
//
// It follows the rules in ESP 1.29's help (section 5): statements start with
// a keyword that is all-lowercase or all-UPPERCASE, arguments are separated by
// spaces (or grouped with "..."), '#' starts a comment, '\' continues the line,
// parameters must be defined before they are used, and everything after END is
// ignored.
'use strict';

const docs = require('../data/esp-docs.json');

const COMMANDS = new Set([...Object.keys(docs.commands), 'special']);
const FUNCTIONS = new Set(Object.keys(docs.functions));
const AT_PARAMS = new Set([...Object.keys(docs.atParams), '@ibody1', '@ibody2']);
const DOT_SUFFIXES = ['nrow', 'ncol', 'size', 'sum', 'norm', 'min', 'max', 'dot'];
const BLOCKS = {
  patbeg: 'patend', ifthen: 'endif', catbeg: 'catend', solbeg: 'solend',
  skbeg: 'skend', macbeg: 'macend', optbeg: 'optend',
};
const CLOSERS = Object.fromEntries(Object.entries(BLOCKS).map(([o, c]) => [c, o]));
// statements whose first argument names (declares) a parameter
const DECLARES = new Set(['despmtr', 'cfgpmtr', 'conpmtr', 'outpmtr', 'dimension', 'set', 'interface', 'getattr', 'patbeg']);
const NOT_IN_UDC = new Set(['despmtr', 'conpmtr', 'lbound', 'ubound']);

// ------------------------------------------------------------- suggestions
function distance(a, b) {
  const m = a.length;
  const n = b.length;
  let prevprev = null;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      // adjacent transposition ("spna" -> "span") counts as one edit
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        cur[j] = Math.min(cur[j], prevprev[j - 2] + 1);
      }
    }
    prevprev = prev;
    prev = cur;
  }
  return prev[n];
}

/** Closest candidates to `word`, best first (at most `max`). */
function suggest(word, candidates, max = 3) {
  const limit = Math.max(1, Math.min(3, Math.floor(word.length / 3)));
  const scored = [];
  for (const c of new Set(candidates)) {
    if (c === word) continue;
    let d = c.toLowerCase() === word.toLowerCase() ? 0.5 : distance(word.toLowerCase(), c.toLowerCase());
    if (d <= limit) scored.push([d, c]);
  }
  scored.sort((x, y) => x[0] - y[0] || x[1].localeCompare(y[1]));
  return scored.slice(0, max).map((s) => s[1]);
}

const didYouMean = (list) =>
  list.length ? ` Did you mean ${list.map((s) => `'${s}'`).join(' or ')}?` : '';

// ---------------------------------------------------------------- parsing
/**
 * Splits text into statements. Each statement has a keyword token and argument
 * tokens. A token is {text, line, col, pos(offset) -> {line, col}}; pos() maps
 * an offset inside the token back to the file, because a "\" continuation can
 * join lines in the middle of a token (even inside "..." quotes).
 */
function parse(text) {
  const lines = text.split(/\r?\n/);
  const statements = [];
  let endLine = -1;
  let inlineData = false; // between "<<" and ">>" (inline file for a UDP)
  let chars = []; // logical statement: [{ch, line, col}]
  const continuations = []; // {line, col}: every '\' that joins two lines
  const flush = () => {
    const joined = chars.map((c) => c.ch).join('');
    const map = chars;
    chars = [];
    const tokens = [];
    const re = /"[^"]*"?|[^\s"]+(?:"[^"]*"?[^\s"]*)*/g;
    let m;
    while ((m = re.exec(joined))) {
      const base = m.index;
      const at = (o) => map[Math.min(base + o, map.length - 1)];
      tokens.push({ text: m[0], line: at(0).line, col: at(0).col, pos: (o) => ({ line: at(o).line, col: at(o).col }) });
    }
    return tokens.length ? { keyword: tokens[0], args: tokens.slice(1), line: tokens[0].line } : null;
  };
  for (let ln = 0; ln < lines.length; ln++) {
    const raw = lines[ln];
    if (inlineData) {
      if (/^\s*>>/.test(raw)) inlineData = false;
      continue;
    }
    // '#' starts a comment; '\' drops the rest of the line and joins the next
    let cont = false;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === '#') break;
      if (ch === '\\') {
        cont = true;
        continuations.push({ line: ln, col: i });
        break;
      }
      chars.push({ ch, line: ln, col: i });
    }
    if (cont) continue;
    const st = flush();
    if (!st) continue;
    if (st.args.some((t) => t.text === '<<')) inlineData = true;
    statements.push(st);
    if (/^(end|END)$/.test(st.keyword.text)) {
      endLine = ln;
      break;
    }
  }
  const last = flush();
  if (last) statements.push(last);
  return { statements, lines, endLine, continuations };
}

/** Parameter name being declared by a token like `x`, `$x`, `x[2]`, `!$pre+i`. */
function declaredName(tokenText) {
  if (tokenText.startsWith('!')) {
    const p = /^!\$([A-Za-z:][\w@:]*)/.exec(tokenText);
    return p ? { dynamicPrefix: p[1] } : { dynamicPrefix: '' };
  }
  const n = /^\$?([A-Za-z:@][\w@:]*)/.exec(tokenText);
  return n ? { name: n[1] } : null;
}

/** PREFIX wing  makes  :span  mean  wing:span  (but ::x is a sketch variable). */
const withPrefix = (name, prefix) => (prefix && /^:[^:]/.test(name) ? prefix + name : name);
const prefixOf = (st) => (st.args[0] && st.args[0].text !== '.' ? st.args[0].text.replace(/^\$/, '') : '');

/** Signature parameters for a command, e.g. BOX -> 6 required. */
function signatureOf(cmd) {
  const entry = docs.commands[cmd];
  if (!entry) return null;
  const params = entry.signature.split(/\s+/).slice(1).filter((p) => !/^\(?deprecat/i.test(p));
  const variadic = params.includes('...');
  let required = params.filter((p) => !p.includes('=') && p !== '...').length;
  if (variadic) required -= 1; // "SELECT $type arg1 ..." needs only $type
  if (cmd === 'udprim' || cmd === 'udparg') required = 1; // name/value pairs are optional
  return { params, required, variadic };
}

/**
 * Finds identifiers in an expression token, with their offsets in the token.
 * Strings ($...), numbers, @-params, function names and dot-suffixes are
 * reported separately.
 */
function scanExpression(tokenText) {
  let s = tokenText.replace(/^"|"$/g, (q) => ' '.repeat(q.length));
  if (s.startsWith('!')) s = ' ' + s.slice(1);
  const blank = (str, re) => str.replace(re, (x) => ' '.repeat(x.length));
  const out = { names: [], functions: [], atParams: [], suffixes: [] };
  s = blank(s, /\$"[^"]*"?|\$(?:'[,+)]|[^\s,+)'#"\\])*/g); // strings: $abc, $"a b"
  if (/^\s*"/.test(tokenText) && /\$/.test(tokenText) === false) s = s.replace(/"/g, ' ');
  let m;
  const at = /@@?[A-Za-z][\w@:]*/g;
  while ((m = at.exec(s))) if (!m[0].startsWith('@@')) out.atParams.push({ text: m[0], at: m.index });
  s = blank(s, /@@?[A-Za-z][\w@:]*/g);
  s = blank(s, /(?<![\w:])(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g); // numbers
  const ident = /([A-Za-z:][\w@:]*)/g;
  while ((m = ident.exec(s))) {
    const before = s[m.index - 1];
    const after = s.slice(m.index + m[0].length).match(/^\s*(.)/);
    if (before === '.') out.suffixes.push({ text: m[0], at: m.index });
    else if (after && after[1] === '(') out.functions.push({ text: m[0], at: m.index });
    else if (!m[0].startsWith('::')) out.names.push({ text: m[0], at: m.index }); // ::x are sketch vars
  }
  return out;
}

/** Names an include-style or ordinary .udc exposes: its INTERFACE args, and
 *  whether it is include-style (INTERFACE . all), plus the names it sets. */
function describeUdc(text) {
  const { statements } = parse(text);
  const args = [];
  let includeStyle = false;
  const sets = [];
  let prefix = '';
  let setsPrefix = false;
  for (const st of statements) {
    const kw = st.keyword.text.toLowerCase();
    if (kw === 'prefix') {
      prefix = prefixOf(st);
      setsPrefix = true;
    }
    if (kw === 'interface') {
      if (st.args[1] && /^\$?all$/i.test(st.args[1].text)) includeStyle = true;
      else if (st.args[0]) args.push(st.args[0].text.replace(/^\$/, ''));
    } else if (DECLARES.has(kw) && st.args[0]) {
      const d = declaredName(st.args[0].text);
      if (d && d.name) sets.push(d.name.startsWith(':') && prefix ? prefix + d.name : d.name);
    }
  }
  // an include-style .udc's PREFIX stays in force for the file that includes it
  return { args, includeStyle, sets, prefix: setsPrefix ? prefix : undefined };
}

// ---------------------------------------------------------------- analyse
/**
 * @param {string} text
 * @param {{isUdc?: boolean, resolveUdc?: (primtype: string) => string|null}} opts
 * @returns {{diagnostics: Array, declarations: Array, stores: Array}}
 */
function analyze(text, opts = {}) {
  const isUdc = !!opts.isUdc;
  const { statements, lines, continuations } = parse(text);
  const diagnostics = [];
  const declarations = []; // {name, line, col, kind}
  const stores = []; // {name, line, col}
  const add = (severity, tok, message, suggestions = [], offset = 0, length) => {
    const len = length === undefined ? tok.text.length - offset : length;
    const from = tok.pos(offset);
    const to = tok.pos(offset + len - 1);
    diagnostics.push({
      severity,
      line: from.line,
      start: from.col,
      end: to.line === from.line ? to.col + 1 : from.col + len,
      message: message + didYouMean(suggestions),
      suggestions,
    });
  };

  // ---- pass 1: every declaration, so "used before declared" can be told
  //      apart from "never declared"
  const firstDecl = new Map();
  const dynamicPrefixes = [];
  let allVisible = false; // include-style .udc (INTERFACE . all) sees caller's names
  let functionStyleUdc = false; // .udc with its own INTERFACE args (own scope)
  const globals = new Set(); // DESPMTR/CFGPMTR/CONPMTR/OUTPMTR exist before the build starts
  const allStores = new Map();
  let prefix1 = '';
  for (const st of statements) {
    const kw = st.keyword.text.toLowerCase();
    const a0 = st.args[0];
    if (kw === 'prefix') prefix1 = prefixOf(st);
    if (kw === 'store' && a0) {
      const d = declaredName(a0.text);
      if (d && d.name && !allStores.has(d.name)) allStores.set(d.name, st.line);
    }
    if (kw === 'interface' && st.args[1] && /^\$?all$/i.test(st.args[1].text)) allVisible = true;
    else if (kw === 'interface') functionStyleUdc = true;
    if (['despmtr', 'cfgpmtr', 'conpmtr', 'outpmtr'].includes(kw) && a0) {
      const d = declaredName(a0.text);
      if (d && d.name) globals.add(withPrefix(d.name, prefix1));
    }
    const names = [];
    if (DECLARES.has(kw) && a0) names.push(a0.text);
    if (kw === 'solbeg' && a0) names.push(...a0.text.replace(/^\$/, '').split(';'));
    if (kw === 'optbeg' && st.args[1]) names.push(st.args[0].text, ...st.args[1].text.replace(/^\$/, '').split(';'));
    for (const n of names) {
      const d = declaredName(n);
      if (!d) continue;
      if (d.dynamicPrefix !== undefined) dynamicPrefixes.push(d.dynamicPrefix);
      else if (!firstDecl.has(withPrefix(d.name, prefix1))) firstDecl.set(withPrefix(d.name, prefix1), st.line);
    }
  }

  // ---- pass 2: walk statements in order
  const declared = new Set(globals);
  const stored = new Set();
  let restoreUnknowable = isUdc; // a .udc can RESTORE what its caller stored
  const dynamicStores = [];
  const stack = [];
  let sawExecutable = false;
  let unresolvedInclude = null; // line of an include we could not read
  let prefix = '';

  const checkName = (tok, rawName, offset) => {
    const name = withPrefix(rawName, prefix);
    if (declared.has(name)) return;
    if (COMMANDS.has(name.toLowerCase()) && name === name.toUpperCase()) return; // IFTHEN oper EQ UNION
    if (dynamicPrefixes.some((p) => name.startsWith(p))) return;
    if (allVisible) return;
    const laterLine = firstDecl.get(name);
    if (laterLine !== undefined && laterLine >= tok.line) {
      add('info', tok, `'${name}' is used before it is SET (line ${laterLine + 1}). OpenCSM evaluates top to bottom.`, [], offset, name.length);
      return;
    }
    if (unresolvedInclude !== null) {
      add('info', tok, `'${name}' is not defined in this file (it may come from the .udc included on line ${unresolvedInclude + 1}).`, suggest(name, [...declared]), offset, name.length);
      return;
    }
    add('warning', tok, `'${name}' is not defined.`, suggest(name, [...declared, ...firstDecl.keys()]), offset, name.length);
  };

  const checkExpressionToken = (tok) => {
    const found = scanExpression(tok.text);
    for (const n of found.names) checkName(tok, n.text, n.at);
    for (const f of found.functions) {
      if (!FUNCTIONS.has(f.text)) {
        add('error', tok, `'${f.text}' is not an OpenCSM function.`, suggest(f.text, FUNCTIONS), f.at, f.text.length);
      }
    }
    for (const p of found.atParams) {
      if (!AT_PARAMS.has(p.text)) {
        add('warning', tok, `'${p.text}' is not a built-in @-parameter.`, suggest(p.text, AT_PARAMS), p.at, p.text.length);
      }
    }
    for (const sfx of found.suffixes) {
      if (!DOT_SUFFIXES.includes(sfx.text)) {
        add('error', tok, `'.${sfx.text}' is not a valid dot-suffix.`, suggest(sfx.text, DOT_SUFFIXES), sfx.at, sfx.text.length);
      }
    }
  };

  for (const st of statements) {
    const kwTok = st.keyword;
    const word = kwTok.text;
    const kw = word.toLowerCase();
    if (kw === 'prefix') prefix = prefixOf(st);

    // -------------------------------------------------- the keyword itself
    if (!COMMANDS.has(kw)) {
      const sugg = suggest(kw, COMMANDS).map((s) => (word === word.toLowerCase() ? s : s.toUpperCase()));
      add('error', kwTok, `'${word}' is not an OpenCSM statement.`, sugg);
      continue;
    }
    if (word !== kw && word !== kw.toUpperCase()) {
      add('error', kwTok, `Statements must be all lowercase or all UPPERCASE.`, [kw.toUpperCase(), kw]);
    }
    if (isUdc && functionStyleUdc && !allVisible && NOT_IN_UDC.has(kw)) add('error', kwTok, `${kw.toUpperCase()} is not allowed in a .udc file.`);
    if (!isUdc && kw === 'interface') add('error', kwTok, 'INTERFACE is only allowed in a .udc file.');
    if (kw === 'interface' && sawExecutable) add('error', kwTok, 'INTERFACE must come before any other statement in a .udc file.');
    if (kw !== 'interface' && kw !== 'attribute') sawExecutable = true; // ATTRIBUTE makes no Branch

    // ------------------------------------------------------ block nesting
    if (BLOCKS[kw]) stack.push({ kw, tok: kwTok });
    else if (CLOSERS[kw]) {
      const top = stack[stack.length - 1];
      if (top && top.kw === CLOSERS[kw]) stack.pop();
      else if (top) add('error', kwTok, `${word} does not match the open ${top.kw.toUpperCase()} on line ${top.tok.line + 1}.`);
      else add('error', kwTok, `${word} has no matching ${CLOSERS[kw].toUpperCase()}.`);
    } else if ((kw === 'else' || kw === 'elseif') && !(stack.length && stack[stack.length - 1].kw === 'ifthen')) {
      add('error', kwTok, `${word} must be inside an IFTHEN ... ENDIF block.`);
    } else if (kw === 'patbreak' && !stack.some((b) => b.kw === 'patbeg')) {
      add('error', kwTok, 'PATBREAK must be inside a PATBEG ... PATEND block.');
    }

    // ------------------------------------------------------ argument count
    const sig = signatureOf(kw);
    if (sig && st.args.length < sig.required) {
      add('error', kwTok, `${kw.toUpperCase()} needs at least ${sig.required} argument${sig.required === 1 ? '' : 's'} (${docs.commands[kw].signature}) but has ${st.args.length}.`);
    }

    // ----------------------------------------------- per-argument checks
    if (kw === 'udprim' || kw === 'udparg') {
      const prim = st.args[0];
      if (prim) {
        let argNames = null;
        const primText = prim.text.replace(/^\$(?=[A-Za-z])/, '');
        if (/^[A-Za-z]\w*$/.test(primText)) {
          const primKey = Object.keys(docs.prims).find((k) => k.toLowerCase() === primText.toLowerCase());
          const known = primKey && docs.prims[primKey];
          if (!known) {
            const sugg = suggest(primText, Object.keys(docs.prims));
            if (sugg.length) add('warning', prim, `'${primText}' is not a UDP/UDF shipped with ESP 1.29.`, sugg);
          } else if (known.args.length) {
            argNames = known.args.map((a) => a.name);
          }
        } else {
          restoreUnknowable = true; // the .udc may STORE bodies
        }
        if (!/^[A-Za-z]\w*$/.test(primText) && opts.resolveUdc) {
          const udcText = /^(!|\$\$\$\/)/.test(prim.text) ? undefined : opts.resolveUdc(prim.text);
          if (udcText === undefined) {
            unresolvedInclude = st.line; // computed name or $ESP_UDC_PATH: cannot follow it
          } else if (udcText === null) {
            add('warning', prim, `Cannot find the .udc file '${prim.text}'.`);
            unresolvedInclude = st.line;
          } else {
            const udc = describeUdc(udcText);
            if (udc.includeStyle) {
              for (const n of udc.sets) declared.add(n);
              if (udc.prefix !== undefined) prefix = udc.prefix;
            }
            else if (udc.args.length) argNames = udc.args;
          }
        }
        for (let i = 1; i < st.args.length; i += 2) {
          const nameTok = st.args[i];
          // ESP matches argument names case-insensitively, and the shipped
          // docs do not list every argument, so only flag likely typos.
          if (argNames && !argNames.some((a) => a.toLowerCase() === nameTok.text.toLowerCase())) {
            const sugg = suggest(nameTok.text, argNames);
            if (sugg.length) add('warning', nameTok, `'${nameTok.text}' is not an argument of ${primText}.`, sugg);
          }
          if (st.args[i + 1]) checkExpressionToken(st.args[i + 1]);
        }
      }
    } else if (sig) {
      st.args.forEach((tok, i) => {
        const param = sig.params[Math.min(i, sig.params.length - 1)] || '';
        const isString = param.startsWith('$') || /^op\d=/.test(param);
        if (i >= sig.params.length && !sig.variadic) return; // extra args are ignored by OpenCSM
        if (DECLARES.has(kw) && i === 0) return; // the name being defined
        if ((kw === 'lbound' || kw === 'ubound') && i === 0) {
          const d = declaredName(tok.text);
          if (d && d.name) checkName(tok, d.name, tok.text.startsWith('$') ? 1 : 0);
          return;
        }
        if (kw === 'restore' && i === 0) {
          const d = declaredName(tok.text);
          if (d && d.name && !restoreUnknowable && !stored.has(d.name) && !dynamicStores.some((p) => d.name.startsWith(p))) {
            const later = allStores.get(d.name);
            if (later !== undefined) add('info', tok, `'${d.name}' is not STOREd until line ${later + 1}.`);
            else add('warning', tok, `Nothing is ever STOREd as '${d.name}'.`, suggest(d.name, [...allStores.keys()]));
          }
          return;
        }
        if (kw === 'set' && i >= 1) return checkExpressionToken(tok);
        if (isString && !tok.text.startsWith('!')) return;
        if ((kw === 'select' || kw === 'evaluate') && i === 0) return;
        checkExpressionToken(tok);
      });
    }

    // ------------------------------------------------- record definitions
    if (DECLARES.has(kw) && st.args[0]) {
      const d = declaredName(st.args[0].text);
      if (d && d.name) {
        declared.add(withPrefix(d.name, prefix));
        declarations.push({ name: withPrefix(d.name, prefix), line: st.args[0].line, col: st.args[0].col, kind: kw, length: st.args[0].text.length });
      }
    }
    if (kw === 'solbeg' && st.args[0]) for (const n of st.args[0].text.replace(/^\$/, '').split(';')) if (n) declared.add(n);
    if (kw === 'optbeg' && st.args[1]) {
      for (const n of [st.args[0].text.replace(/^\$/, ''), ...st.args[1].text.replace(/^\$/, '').split(';')]) if (n) declared.add(n);
    }
    if (kw === 'store' && st.args[0]) {
      const d = declaredName(st.args[0].text);
      if (d && d.name) {
        stored.add(d.name);
        stores.push({ name: d.name, line: st.args[0].line, col: st.args[0].col });
      } else if (d && d.dynamicPrefix !== undefined) dynamicStores.push(d.dynamicPrefix);
    }
  }
  // "EXTRUDE 0 0 1  \ note" followed by a new statement: the '\' was meant as a
  // comment, but it glues the next line on and that statement is lost.
  for (const c of continuations) {
    let next = c.line + 1;
    while (next < lines.length && /^\s*(#.*)?$/.test(lines[next])) next++;
    const m = next < lines.length && /^\s*([A-Za-z]+)(?=\s|$)/.exec(lines[next]);
    if (m && COMMANDS.has(m[1].toLowerCase()) && (m[1] === m[1].toUpperCase() || m[1] === m[1].toLowerCase())) {
      const tok = { text: '\\', line: c.line, col: c.col, pos: () => ({ line: c.line, col: c.col }) };
      add('warning', tok, `This backslash joins line ${next + 1} (${m[1]} ...) onto this statement, so that ${m[1]} never runs. Use '#' for a comment.`, ['#']);
    }
  }
  for (const open of stack) {
    add('error', open.tok, `${open.tok.text} has no matching ${BLOCKS[open.kw].toUpperCase()}.`);
  }
  return { diagnostics, declarations, stores };
}

module.exports = { analyze, parse, suggest, distance, scanExpression, describeUdc, signatureOf, docs };
