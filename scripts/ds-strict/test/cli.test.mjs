// End to end: a throwaway git repo, the CLI run with --base, exit codes and output.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'check-ds-strict.mjs');

function repo() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ds-strict-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'base.tsx'), 'export const a = 1;\n');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD').trim();
  return { root, git, base };
}

const run = (root, base, extra = []) =>
  spawnSync(process.execPath, [SCRIPT, '--base', base, '--root', root, ...extra], { encoding: 'utf8' });

test('new violation in a changed file fails with file:line', () => {
  const { root, git, base } = repo();
  writeFileSync(path.join(root, 'src', 'new.tsx'), 'export const c = "#ff0000";\n');
  git('add', '.');
  git('commit', '-q', '-m', 'feat');
  const r = run(root, base);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /src\/new\.tsx:1 ds-strict-units/);
});

test('clean change passes and prints the count', () => {
  const { root, git, base } = repo();
  writeFileSync(path.join(root, 'src', 'ok.tsx'), 'export const c = "rds-x";\n');
  git('add', '.');
  git('commit', '-q', '-m', 'feat');
  const r = run(root, base);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /1 changed UI file\(s\) clean/);
});

test('files outside --paths are not checked', () => {
  const { root, git, base } = repo();
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'x.tsx'), 'export const c = "#ff0000";\n');
  git('add', '.');
  git('commit', '-q', '-m', 'docs');
  const r = run(root, base);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /no changed UI files/);
});

test('legacy file allows the known violation and hints when it is fixed', () => {
  const { root, git, base } = repo();
  writeFileSync(path.join(root, 'src', 'old.tsx'), 'export const c = "#ff0000";\n');
  git('add', '.');
  git('commit', '-q', '-m', 'feat');
  const legacy = [{ file: 'src/old.tsx', rule: 'ds-strict-units', text: 'export const c = "#ff0000";' }];
  writeFileSync(path.join(root, 'ds-strict-legacy.json'), JSON.stringify(legacy));
  const pass = run(root, base);
  assert.equal(pass.status, 0, pass.stderr);
  assert.match(pass.stdout, /1 legacy violation\(s\) allowed/);

  // fixing the line leaves a stale legacy entry: still exit 0, with a removal hint
  writeFileSync(path.join(root, 'src', 'old.tsx'), 'export const c = "rds-ok";\n');
  git('add', '.');
  git('commit', '-q', '-m', 'fix');
  const fixed = run(root, base);
  assert.equal(fixed.status, 0, fixed.stderr);
  assert.match(fixed.stdout, /legacy entry fixed, remove it from ds-strict-legacy\.json: src\/old\.tsx ds-strict-units/);
});

test('missing --base is a usage error (exit 2)', () => {
  const { root } = repo();
  const r = spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8' });
  assert.equal(r.status, 2);
});

test('default prefixes allow cds--; --prefixes rds-,rk- flags it', () => {
  const { root, git, base } = repo();
  writeFileSync(path.join(root, 'src', 'carbon.tsx'), 'export const c = <div className="cds--button" />;\n');
  git('add', '.');
  git('commit', '-q', '-m', 'feat');
  const ok = run(root, base);
  assert.equal(ok.status, 0, ok.stderr);
  const plain = run(root, base, ['--prefixes', 'rds-,rk-']);
  assert.equal(plain.status, 1, plain.stdout);
  assert.match(plain.stderr, /src\/carbon\.tsx:1 ds-strict-class/);
});

test('runs without --ds-dts: carbon name rule off, notice printed, exit 0', () => {
  const { root, git, base } = repo();
  writeFileSync(path.join(root, 'src', 'imp.tsx'), "import { Button } from '@carbon/react';\nexport const x = 1;\n");
  git('add', '.');
  git('commit', '-q', '-m', 'feat');
  const r = run(root, base);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /::notice::check-ds-strict: no DS declarations/);
  assert.doesNotMatch(r.stderr, /ds-strict-carbon/);
});
