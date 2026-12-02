#!/usr/bin/env node
// DS strict guard. Checks only UI files changed vs --base (git diff <base>...HEAD), filtered by --paths globs
// and by UI extensions. Rules: ds-strict-css, ds-strict-units, ds-strict-carbon, ds-strict-shell, ds-strict-class.
// Ratchet: a violation listed in --legacy (file + rule + line text) is allowed; any new one fails.
// Usage (from the repo root):
//   node check-ds-strict.mjs --base <sha> [--paths 'src/**'] [--legacy ds-strict-legacy.json]
//                            [--prefixes 'rds-,rk-,cds--'] [--ds-dts path/to/index.d.ts] [--root .]
// Exit: 0 clean, 1 new violations, 2 usage or config error. Node built-ins only.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const UI_EXTS = ['.css', '.scss', '.html', '.js', '.jsx', '.ts', '.tsx', '.vue'];
const STYLE_FILE = /\.(css|scss)$/;
const SCRIPT_FILE = /\.(js|jsx|ts|tsx|vue)$/;
const TEST_FILE = /(\.(test|spec)\.[jt]sx?$|(^|\/)tests?\/)/;
const DEFAULT_PREFIXES = 'rds-,rk-,cds--';
const DEFAULT_PATHS = 'src/**';
const DEFAULT_LEGACY = 'ds-strict-legacy.json';
const DEFAULT_DTS = 'node_modules/@reika-ds/react/dist/index.d.ts';

// Carbon app-shell components: modules render inside the shell, they must not build one.
export const SHELL_IMPORTS = new Set(['Header', 'HeaderName', 'SideNav', 'SideNavItems', 'Content', 'HeaderGlobalBar']);
// File names like AppShell.tsx, shell.tsx, app-frame.tsx; not framework.js.
const SHELL_NAME = /(^|[a-z_.-])(shell|frame)(?![a-z])/i;

const HEX = /(?<![\w&])#[0-9a-fA-F]{3,8}\b/g;
const LENGTH = /(?<![\w$#.\-])-?(\d*\.?\d+)(px|rem)\b/g;
const INLINE_STYLE = /style=\{\{([\s\S]*?)\}\}/g;
const CLASS_ATTR = /\b(?:className|class)\s*=\s*(?:\{([^}]*)\}|"([^"]*)"|'([^']*)')/g;
const CLASS_LITERAL = /'([^'\n]*)'|"([^"\n]*)"|`([^`]*)`/g;
const CARBON_IMPORT = /import\s+(type\s+)?\{([^}]*)\}\s*from\s*['"]@carbon\/react['"]/g;

// Comments are blanked to spaces, never deleted: the result has the same length and the same line breaks
// (\n and \r) as the input, so offsets matched in the stripped text point at the same place in the original.
export const stripComments = (text) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\r\n]/g, ' '))
    .replace(/(^|[^\S\r\n])\/\/[^\r\n]*/gm, (m, pre) => pre + ' '.repeat(m.length - pre.length));

// Export names of a .d.ts barrel (value exports only, aliases resolve to the exported name).
export function dsExportNames(dtsText) {
  const names = new Set();
  for (const m of dtsText.matchAll(/^export \{([^}]*)\}/gm)) {
    for (const raw of m[1].split(',')) {
      const name = raw.trim().split(/\s+as\s+/).pop().trim();
      if (/^[A-Z]/.test(name)) names.add(name);
    }
  }
  return names;
}

// Rules for one changed file. Returns [{ file, line, rule, message, text }].
export function checkFile(rel, text, { dsNames = new Set(), prefixes = ['rds-', 'rk-', 'cds--'] } = {}) {
  const out = [];
  const raw = text.split('\n');
  const lineOf = (idx) => text.slice(0, idx).split('\n').length;
  const push = (idx, rule, message) => {
    const line = lineOf(idx);
    out.push({ file: rel, line, rule, message, text: (raw[line - 1] ?? '').trim() });
  };

  if (STYLE_FILE.test(rel)) push(0, 'ds-strict-css', 'stylesheet in a changed UI file; use DS components and props');
  if (SHELL_NAME.test(path.posix.basename(rel))) {
    push(0, 'ds-strict-shell', 'file named like a shell/frame; modules render inside the app shell');
  }
  if (!UI_EXTS.some((e) => rel.endsWith(e)) || TEST_FILE.test(rel) || STYLE_FILE.test(rel)) return out;

  const code = stripComments(text);

  if (SCRIPT_FILE.test(rel)) {
    for (const m of code.matchAll(CARBON_IMPORT)) {
      if (m[1]) continue; // import type {...}
      for (const item of m[2].split(',')) {
        if (/^\s*type\s/.test(item)) continue;
        const name = item.trim().split(/\s+as\s+/)[0].trim();
        if (!name) continue;
        if (SHELL_IMPORTS.has(name)) {
          push(m.index, 'ds-strict-shell', `${name} from @carbon/react; modules render inside the app shell, do not build a shell`);
        } else if (dsNames.has(name)) {
          push(m.index, 'ds-strict-carbon', `${name} imported from @carbon/react; use ${name} from the DS package`);
        }
      }
    }
  }

  for (const m of code.matchAll(HEX)) push(m.index, 'ds-strict-units', `hex colour ${m[0]}; use a token`);
  for (const m of code.matchAll(LENGTH)) {
    if (+m[1] === 0) continue;
    push(m.index, 'ds-strict-units', `${m[0]} literal; use a DS token or spacing step`);
  }
  for (const m of code.matchAll(INLINE_STYLE)) {
    const body = m[1];
    if (/[{,]\s*['"]?[\w-]+['"]?\s*:\s*-?\d/.test(`{${body}`) || /\d(px|rem|em)\b/.test(body)) {
      push(m.index, 'ds-strict-units', 'inline style with a numeric value; move layout values into a class or DS token');
    }
  }

  for (const m of code.matchAll(CLASS_ATTR)) {
    const literals = m[1] !== undefined
      ? [...m[1].matchAll(CLASS_LITERAL)].map((x) => x[1] ?? x[2] ?? x[3])
      : [m[2] ?? m[3] ?? ''];
    for (const lit of literals) {
      const bad = lit
        .replace(/\$\{[^}]*\}/g, ' ')
        .split(/\s+/)
        .filter(Boolean)
        .find((t) => !prefixes.some((p) => t.startsWith(p)));
      if (bad) {
        push(m.index, 'ds-strict-class', `class "${bad}" is not ${prefixes.join(' or ')}; style through DS components`);
        break;
      }
    }
  }
  return out;
}

// Glob to RegExp: ** matches across folders, * within one segment, ? one character.
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') {
        re += '(?:.*/)?';
        i += 2;
      } else {
        re += '.*';
        i += 1;
      }
    } else if (c === '*') {
      re += '[^/]*';
    } else if (c === '?') {
      re += '[^/]';
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`);
}

export const matchesAny = (rel, globs) => globs.some((g) => globToRegExp(g).test(rel));

export function changedFiles(root, base) {
  const out = execFileSync('git', ['diff', '--name-only', `${base}...HEAD`], { cwd: root, encoding: 'utf8' });
  return out.split('\n').map((s) => s.trim()).filter(Boolean);
}

// Legacy file: an array of {file, rule, text}, or {violations: [...]} to allow a _comment.
export function loadLegacy(file) {
  if (!existsSync(file)) return [];
  const data = JSON.parse(readFileSync(file, 'utf8'));
  const list = Array.isArray(data) ? data : data?.violations;
  const ok = Array.isArray(list) && list.every((e) => typeof e?.file === 'string' && typeof e.rule === 'string' && typeof e.text === 'string');
  if (!ok) throw new Error(`${file}: expected an array of {file, rule, text}`);
  return list;
}

const fingerprint = (p) => `${p.file}\u0000${p.rule}\u0000${p.text}`;

// Ratchet: each legacy entry allows one matching violation. Returns the new violations and the legacy
// entries that no longer occur in the files that were checked (fixed; remove them from the legacy file).
export function applyLegacy(problems, legacy, checkedFiles) {
  const counts = new Map();
  for (const e of legacy) counts.set(fingerprint(e), (counts.get(fingerprint(e)) ?? 0) + 1);
  const fresh = [];
  for (const p of problems) {
    const k = fingerprint(p);
    const n = counts.get(k) ?? 0;
    if (n > 0) counts.set(k, n - 1);
    else fresh.push(p);
  }
  const fixed = [];
  const left = new Map(counts);
  for (const e of legacy) {
    const k = fingerprint(e);
    if (checkedFiles.has(e.file) && (left.get(k) ?? 0) > 0) {
      fixed.push(e);
      left.set(k, left.get(k) - 1);
    }
  }
  return { fresh, fixed };
}

// Runs the guard over changed files. `changed` overrides the git diff (used by tests).
export function runCheck({ root, base, paths = [DEFAULT_PATHS], prefixes = ['rds-', 'rk-', 'cds--'], legacyPath = DEFAULT_LEGACY, dsNames = new Set(), changed }) {
  const files = (changed ?? changedFiles(root, base))
    .filter((f) => matchesAny(f, paths) && UI_EXTS.some((e) => f.endsWith(e)) && existsSync(path.resolve(root, f)));
  const problems = [];
  for (const f of files) {
    problems.push(...checkFile(f, readFileSync(path.resolve(root, f), 'utf8'), { dsNames, prefixes }));
  }
  const legacy = loadLegacy(path.resolve(root, legacyPath));
  const { fresh, fixed } = applyLegacy(problems, legacy, new Set(files));
  return { files, problems, fresh, fixed, allowed: problems.length - fresh.length };
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const val = argv[i + 1];
    if (!key?.startsWith('--') || val === undefined || val.startsWith('--')) throw new Error(`bad argument near ${key ?? '(end)'}`);
    opts[key.slice(2)] = val;
  }
  return opts;
}

const splitList = (s, fallback) => (s ?? fallback).split(',').map((x) => x.trim()).filter(Boolean);

function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(`check-ds-strict: ${e.message}`);
    return 2;
  }
  if (!opts.base) {
    console.error('check-ds-strict: --base <sha> is required');
    return 2;
  }
  const root = path.resolve(opts.root ?? '.');
  const prefixes = splitList(opts.prefixes, DEFAULT_PREFIXES);
  const legacyPath = opts.legacy ?? DEFAULT_LEGACY;

  let dsNames = new Set();
  const dtsPath = path.resolve(root, opts['ds-dts'] ?? DEFAULT_DTS);
  if (opts['ds-dts'] !== undefined && !existsSync(dtsPath)) {
    console.error(`check-ds-strict: --ds-dts ${opts['ds-dts']} not found`);
    return 2;
  }
  if (existsSync(dtsPath)) dsNames = dsExportNames(readFileSync(dtsPath, 'utf8'));
  else console.log(`::notice::check-ds-strict: no DS declarations at ${DEFAULT_DTS}; carbon name rule off (shell imports still checked)`);

  let result;
  try {
    result = runCheck({ root, base: opts.base, paths: splitList(opts.paths, DEFAULT_PATHS), prefixes, legacyPath, dsNames });
  } catch (e) {
    console.error(`check-ds-strict: ${e.message}`);
    return 2;
  }

  for (const e of result.fixed) {
    console.log(`check-ds-strict: legacy entry fixed, remove it from ${legacyPath}: ${e.file} ${e.rule}`);
  }
  if (result.files.length === 0) {
    console.log('check-ds-strict: no changed UI files in scope; nothing to check');
    return 0;
  }
  if (result.fresh.length > 0) {
    for (const p of result.fresh) console.error(`${p.file}:${p.line} ${p.rule}: ${p.message}\n    ${p.text}`);
    console.error(`check-ds-strict: ${result.fresh.length} new violation(s) in ${result.files.length} changed UI file(s)`);
    return 1;
  }
  console.log(`check-ds-strict: ${result.files.length} changed UI file(s) clean (${result.allowed} legacy violation(s) allowed)`);
  return 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exitCode = main(process.argv.slice(2));
