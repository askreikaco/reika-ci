// Ratchet: legacy violations pass, new ones fail, fixed legacy entries are reported.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyLegacy, checkFile } from '../check-ds-strict.mjs';

const hit = (file, text) => checkFile(file, text, {}).filter((p) => p.rule === 'ds-strict-units');
const legacyOf = (problems) => problems.map((p) => ({ file: p.file, rule: p.rule, text: p.text }));
const checked = new Set(['src/a.tsx']);

test('ratchet pass: every violation is listed in legacy', () => {
  const problems = hit('src/a.tsx', 'const c = "#ff0000";\n');
  const { fresh, fixed } = applyLegacy(problems, legacyOf(problems), checked);
  assert.equal(fresh.length, 0);
  assert.equal(fixed.length, 0);
});

test('ratchet fail: a new violation not in legacy is reported', () => {
  const legacy = legacyOf(hit('src/a.tsx', 'const c = "#ff0000";\n'));
  const problems = hit('src/a.tsx', 'const c = "#ff0000";\nconst d = "#00ff00";\n');
  const { fresh } = applyLegacy(problems, legacy, checked);
  assert.equal(fresh.length, 1);
  assert.match(fresh[0].text, /#00ff00/);
});

test('ratchet: line moves do not create new violations (fingerprint is text, not line)', () => {
  const legacy = legacyOf(hit('src/a.tsx', 'const c = "#ff0000";\n'));
  const problems = hit('src/a.tsx', '\n\n\nconst c = "#ff0000";\n');
  assert.equal(applyLegacy(problems, legacy, checked).fresh.length, 0);
});

test('ratchet: each legacy entry allows one occurrence only', () => {
  const legacy = legacyOf(hit('src/a.tsx', 'const c = "#ff0000";\n'));
  const problems = hit('src/a.tsx', 'const c = "#ff0000";\nconst c2 = "#ff0000";\n');
  assert.equal(applyLegacy(problems, legacy, checked).fresh.length, 1);
});

test('ratchet: fixed legacy entries are reported only for checked files', () => {
  const legacy = [
    { file: 'src/a.tsx', rule: 'ds-strict-units', text: 'const c = "#ff0000";' },
    { file: 'src/other.tsx', rule: 'ds-strict-units', text: 'const z = "#000000";' },
  ];
  const { fresh, fixed } = applyLegacy([], legacy, checked);
  assert.equal(fresh.length, 0);
  assert.deepEqual(fixed.map((e) => e.file), ['src/a.tsx']);
});

test('legacy violation below comments is legacy, not new', () => {
  const src = '// comment one\n/* comment\n two */\nconst c = "#ff0000";\n';
  const problems = hit('src/a.tsx', src);
  assert.equal(problems.length, 1);
  assert.equal(problems[0].line, 4);
  const legacy = [{ file: 'src/a.tsx', rule: 'ds-strict-units', text: 'const c = "#ff0000";' }];
  const { fresh, fixed } = applyLegacy(problems, legacy, checked);
  assert.equal(fresh.length, 0);
  assert.equal(fixed.length, 0);
});
