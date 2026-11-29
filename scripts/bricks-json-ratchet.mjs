#!/usr/bin/env node
// Bricks JSON ratchet: compare the BASE and HEAD snapshot trees (site-content/<env>) and fail only when a metric gets worse.
// Usage: node bricks-json-ratchet.mjs --base <env-dir> --head <env-dir> [--theme-base-dir <dir>] [--theme-head-dir <dir>]
// Exit: 0 ok, 1 ratchet failed, 2 usage or read error.
// Net CSS gate (owner 2026-11-29): net_css_bytes = Bricks custom CSS bytes + theme CSS bytes (themes/**/*.css of the
// caller repo's main at the snapshot time). It fails only when it rises. Each theme dir holds a themes/ folder.
// Other metrics: important, id_selectors, booster_new, raw_hex and empty_global_classes fail on any rise; new non-empty
// global classes are allowed (global_classes_count is printed, not gated).
// Custom CSS inside Bricks data is extracted and checked with the css-ratchet.mjs analysers (imported, not copied).
// Each CSS string gets '%root%' replaced by '.root-ph' first. Keys found in the 2026-11 snapshots:
//   _cssCustom, _cssCustom:<breakpoint|state> (global classes, components, element settings)
//   customCss under _bricks_page_settings (page and template custom CSS)
// Needs CSS_GATE_TOOLS (node_modules with stylelint, fast-glob, @projectwallace/css-analyzer), as css-ratchet.mjs does.
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const cssRatchet = await import(pathToFileURL(path.join(here, 'css-ratchet.mjs')).href);
const { analyzeTree, boosterTable, boosterNew, cssDeclarations, HEX_RE } = cssRatchet;

const ROOT_PH = '.root-ph'; // Bricks %root% placeholder: one class, so the selector parses like a normal rule
const HEX_LITERAL = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const isCssKey = (k) => k.startsWith('_cssCustom') || k === 'customCss';
const isColourKey = (k) => /colou?r$/i.test(k);

function parseArgs(argv) {
  const opts = { base: null, head: null, themeBaseDir: null, themeHeadDir: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--base') opts.base = argv[++i];
    else if (a === '--head') opts.head = argv[++i];
    else if (a === '--theme-base-dir') opts.themeBaseDir = argv[++i];
    else if (a === '--theme-head-dir') opts.themeHeadDir = argv[++i];
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!opts.base || !opts.head) throw new Error('usage: bricks-json-ratchet.mjs --base <env-dir> --head <env-dir>');
  return opts;
}

// All *.json under root/sub, relative to root, sorted. A missing folder is empty.
function listJson(root, sub) {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && e.name.endsWith('.json')) out.push(path.relative(root, p));
    }
  };
  try {
    walk(path.join(root, sub));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  return out.sort();
}

function readJsonOr(root, rel, fallback) {
  try {
    return JSON.parse(readFileSync(path.join(root, rel), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw new Error(`${rel}: ${e.message}`);
  }
}

// Objects with an id get '#id' as their path segment, so locations survive reordering; other array items get '[i]'.
const seg = (v, i) => (v && typeof v === 'object' && typeof v.id === 'string' ? `#${v.id}` : `[${i}]`);

// Walk one JSON document and collect custom CSS strings, colour objects with a literal hex, and string colour settings.
function walkDoc(node, file, loc, out) {
  if (Array.isArray(node)) {
    node.forEach((v, i) => walkDoc(v, file, `${loc}${seg(v, i)}`, out));
    return;
  }
  if (!node || typeof node !== 'object') return;
  // A colour object ({hex} / {raw}) holding a literal hex instead of a palette var or id: one per object.
  if ([node.hex, node.raw].some((x) => typeof x === 'string' && HEX_LITERAL.test(x))) {
    out.colours.push({ file, loc });
  }
  for (const [k, v] of Object.entries(node)) {
    const next = `${loc}.${k}`;
    if (typeof v === 'string' && isCssKey(k)) out.css.push({ file, loc: next, key: k, css: v });
    else if (typeof v === 'string' && isColourKey(k) && HEX_LITERAL.test(v)) out.stringColours.push({ file, loc: next });
    else walkDoc(v, file, next, out);
  }
}

function readTree(root) {
  const out = { css: [], colours: [], stringColours: [] };
  for (const file of [...listJson(root, 'options'), ...listJson(root, 'bricks')]) {
    walkDoc(readJsonOr(root, file, null), file, '', out);
  }
  const classes = readJsonOr(root, 'options/bricks_global_classes.json', []);
  const variables = readJsonOr(root, 'options/bricks_global_variables.json', []);
  out.classes = Array.isArray(classes) ? classes : [];
  out.variables = Array.isArray(variables) ? variables : [];
  out.emptyClasses = out.classes.filter((c) => !c.settings || Object.keys(c.settings).length === 0);
  return out;
}

// Write each custom CSS string to its own file, '%root%' replaced (cNNNNN.css, index-aligned with items).
function materialise(dir, items) {
  mkdirSync(dir, { recursive: true });
  return items.map((it, i) => {
    const name = `c${String(i).padStart(5, '0')}.css`;
    writeFileSync(path.join(dir, name), it.css.split('%root%').join(ROOT_PH));
    return name;
  });
}

// Theme CSS bytes: every themes/**/*.css under dir (same ignores as css-ratchet: node_modules, *.min.css). No themes/ = 0.
function themeBytes(dir) {
  if (!dir) return { bytes: 0, files: 0, supplied: false };
  let bytes = 0;
  let files = 0;
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name !== 'node_modules' && e.name !== '.git') walk(p);
      } else if (e.isFile() && e.name.endsWith('.css') && !e.name.endsWith('.min.css')) {
        bytes += statSync(p).size;
        files++;
      }
    }
  };
  try {
    walk(path.join(dir, 'themes'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  return { bytes, files, supplied: true };
}

const hexCount = (css) => cssDeclarations(css).reduce((n, d) => n + (d.value.match(HEX_RE) || []).length, 0);

// Identity of an item for offender lines: file:loc, with '#n' for an exact repeat inside one file.
function identities(list) {
  const seen = new Map();
  return list.map((it) => {
    const id = `${it.file}:${it.loc}`;
    const n = seen.get(id) || 0;
    seen.set(id, n + 1);
    return n ? `${id}#${n}` : id;
  });
}

// Extract one tree, write its CSS to tmp/<label>, and compute the per-item metrics with the css-ratchet analysers.
function analyse(root, tmp) {
  const tree = readTree(root);
  const names = materialise(tmp, tree.css);
  const metrics = tree.css.map((it, i) => {
    const r = analyzeTree(tmp, [names[i]]);
    return { bytes: Buffer.byteLength(it.css, 'utf8'), imp: r.importants, ids: r.ids, hex: hexCount(it.css) };
  });
  return {
    tree,
    names,
    metrics,
    boosters: boosterTable(tmp, names),
    ids: identities(tree.css),
    colourIds: identities(tree.colours),
    stringIds: identities(tree.stringColours),
  };
}

const sum = (xs, f) => xs.reduce((n, x) => n + f(x), 0);
const hexTotal = (A) => sum(A.metrics, (m) => m.hex) + A.tree.colours.length;

function countKeys(tree) {
  const keys = {};
  for (const it of tree.css) keys[it.key] = (keys[it.key] || 0) + 1;
  return JSON.stringify(keys);
}

function gate(baseRoot, headRoot, tmpRoot, themeBase, themeHead) {
  const B = analyse(baseRoot, path.join(tmpRoot, 'base'));
  const H = analyse(headRoot, path.join(tmpRoot, 'head'));
  const boost = boosterNew(B.boosters, H.boosters);
  const customB = sum(B.metrics, (m) => m.bytes);
  const customH = sum(H.metrics, (m) => m.bytes);

  // Net CSS gate: only net_css_bytes fails on bytes. custom_css_bytes and theme_css_bytes are shown for context.
  const rows = [
    { metric: 'custom_css_bytes', base: customB, head: customH, gated: false },
    { metric: 'theme_css_bytes', base: themeBase.bytes, head: themeHead.bytes, gated: false },
    { metric: 'net_css_bytes', base: customB + themeBase.bytes, head: customH + themeHead.bytes, gated: true },
    { metric: 'important', base: sum(B.metrics, (m) => m.imp), head: sum(H.metrics, (m) => m.imp), gated: true },
    { metric: 'id_selectors', base: sum(B.metrics, (m) => m.ids), head: sum(H.metrics, (m) => m.ids), gated: true },
    { metric: 'booster_new', base: 0, head: boost.total, gated: true },
    { metric: 'raw_hex', base: hexTotal(B), head: hexTotal(H), gated: true },
    { metric: 'global_classes_count', base: B.tree.classes.length, head: H.tree.classes.length, gated: false },
    { metric: 'empty_global_classes', base: B.tree.emptyClasses.length, head: H.tree.emptyClasses.length, gated: true },
    { metric: 'variables_count', base: B.tree.variables.length, head: H.tree.variables.length, gated: false },
  ];
  for (const r of rows) r.fail = r.gated && r.head > r.base;

  // Offenders: items whose metric rose (matched by file:location), booster sites, and added classes or variables.
  const offenders = [];
  for (const [metric, pick] of [
    ['custom_css_bytes', (m) => m.bytes],
    ['important', (m) => m.imp],
    ['id_selectors', (m) => m.ids],
    ['raw_hex', (m) => m.hex],
  ]) {
    const was = new Map(B.ids.map((id, i) => [id, pick(B.metrics[i])]));
    H.ids.forEach((id, i) => {
      const delta = pick(H.metrics[i]) - (was.get(id) || 0);
      if (delta > 0) offenders.push({ metric, where: id, delta });
    });
  }
  const baseColours = new Set(B.colourIds);
  H.colourIds.forEach((id) => {
    if (!baseColours.has(id)) offenders.push({ metric: 'raw_hex', where: id, delta: 1 });
  });
  for (const o of boost.offenders) {
    for (const site of o.sites) {
      const i = H.names.indexOf(site.at.split(':')[0]);
      offenders.push({ metric: 'booster_new', where: H.ids[i] || site.at, delta: site.n, sel: site.sel });
    }
  }
  const addedBy = (baseList, headList, metric, label) => {
    const had = new Set(baseList.map((x) => x.id));
    for (const x of headList) if (!had.has(x.id)) offenders.push({ metric, where: label(x), delta: 1 });
  };
  addedBy(B.tree.classes, H.tree.classes, 'global_classes_count', (c) => `class:${c.name}`);
  addedBy(B.tree.emptyClasses, H.tree.emptyClasses, 'empty_global_classes', (c) => `class:${c.name}`);
  addedBy(B.tree.variables, H.tree.variables, 'variables_count', (v) => `variable:${v.name}`);
  return { B, H, rows, offenders };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'bricks-json-'));
  try {
    const themeBase = themeBytes(opts.themeBaseDir && path.resolve(opts.themeBaseDir));
    const themeHead = themeBytes(opts.themeHeadDir && path.resolve(opts.themeHeadDir));
    const { B, H, rows, offenders } = gate(path.resolve(opts.base), path.resolve(opts.head), tmp, themeBase, themeHead);

    const status = (r) => (r.fail ? 'FAIL' : r.gated ? 'ok' : 'info');
    const lines = ['| metric | base | head | delta | status |', '|---|---:|---:|---:|---|'];
    for (const r of rows) lines.push(`| ${r.metric} | ${r.base} | ${r.head} | ${r.head - r.base} | ${status(r)} |`);
    lines.push('');
    const net = rows.find((r) => r.metric === 'net_css_bytes');
    lines.push(`net CSS delta (custom + theme): ${net.head - net.base} B (${net.base} -> ${net.head}), gate: fail only if it rises`);
    lines.push(`theme CSS files: base=${themeBase.files} head=${themeHead.files} (themes/**/*.css; supplied: base=${themeBase.supplied} head=${themeHead.supplied})`);
    lines.push(`custom CSS strings: base=${B.tree.css.length} head=${H.tree.css.length}`);
    lines.push(`custom CSS keys (head): ${countKeys(H.tree)}`);
    lines.push(`custom CSS keys (base): ${countKeys(B.tree)}`);
    lines.push(`info, not gated: literal hex in colour-named string settings: base=${B.stringIds.length} head=${H.stringIds.length}`);
    const table = lines.join('\n');
    console.log(table);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Bricks JSON ratchet\n\n${table}\n`);

    if (offenders.length) {
      console.log('offenders (metric, file:location, delta):');
      for (const o of offenders) console.log(`  ${o.metric}\t${o.where}\t+${o.delta}${o.sel ? `\t${o.sel}` : ''}`);
    }
    const failed = rows.filter((r) => r.fail);
    if (failed.length) {
      for (const r of failed) console.error(`::error::bricks-json ratchet failed: ${r.metric} ${r.base} -> ${r.head}`);
      for (const o of offenders) console.error(`::error::bricks-json ${o.metric}: ${o.where} (+${o.delta})`);
      process.exitCode = 1;
    } else {
      console.log('bricks-json ratchet: ok');
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const isEntry = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  main().catch((e) => {
    console.error(e && e.stack ? e.stack : e);
    process.exitCode = 2;
  });
}
