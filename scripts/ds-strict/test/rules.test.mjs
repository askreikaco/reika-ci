// One fixture per rule (ds-strict-css, -units, -carbon, -shell, -class) plus the clean cases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkFile } from '../check-ds-strict.mjs';

const opts = { dsNames: new Set(['Button', 'Tag']), prefixes: ['rds-', 'rk-'] };
const rules = (rel, text) => checkFile(rel, text, opts).map((p) => p.rule);

test('css: stylesheet in a changed UI file', () => {
  assert.deepEqual(rules('src/a.css', '.x { color: red; }\n'), ['ds-strict-css']);
  assert.deepEqual(rules('src/a.scss', '.x {}\n'), ['ds-strict-css']);
});

test('units: hex colour, px literal, inline numeric style', () => {
  assert.deepEqual(rules('src/a.tsx', 'const c = "#ff0000";\n'), ['ds-strict-units']);
  assert.deepEqual(rules('src/a.tsx', 'const p = 12px;\n'), ['ds-strict-units']);
  assert.deepEqual(rules('src/a.tsx', 'const x = <div style={{ width: 100 }} />;\n'), ['ds-strict-units']);
  // zero, percentages and DS tokens pass
  assert.deepEqual(rules('src/a.tsx', 'const p = 0px; const w = "50%";\n'), []);
});

test('carbon: DS component imported from @carbon/react', () => {
  const r = checkFile('src/a.tsx', "import { Button } from '@carbon/react';\n", opts);
  assert.deepEqual(r.map((p) => p.rule), ['ds-strict-carbon']);
  assert.match(r[0].message, /use Button from the DS package/);
});

test('carbon: type-only and non-DS imports pass', () => {
  assert.deepEqual(rules('src/a.tsx', "import type { Button } from '@carbon/react';\n"), []);
  assert.deepEqual(rules('src/a.tsx', "import { DataTable } from '@carbon/react';\n"), []);
});

test('shell: app-shell import and shell-named file', () => {
  assert.deepEqual(rules('src/a.tsx', "import { SideNav } from '@carbon/react';\n"), ['ds-strict-shell']);
  assert.deepEqual(rules('src/AppShell.tsx', 'export const x = 1;\n'), ['ds-strict-shell']);
  assert.deepEqual(rules('src/framework.tsx', 'export const x = 1;\n'), []);
});

test('class: non-prefixed class name, DS prefix and dynamic props pass', () => {
  assert.deepEqual(rules('src/a.tsx', '<div className="btn-primary" />\n'), ['ds-strict-class']);
  assert.deepEqual(rules('src/a.tsx', '<div className="rds-card rk-row" />\n'), []);
  assert.deepEqual(rules('src/a.tsx', '<div className={props.className} />\n'), []);
  assert.deepEqual(rules('src/a.tsx', '<div className={`rk-${x}`} />\n'), []);
});

test('comments and test files are not checked for code rules', () => {
  assert.deepEqual(rules('src/a.tsx', '// color #ff0000 and 12px\n'), []);
  assert.deepEqual(rules('src/a.test.tsx', 'const c = "#ff0000";\n'), []);
});

test('class: cds-- (Carbon) prefix passes by default, flagged when prefixes are overridden', () => {
  const byDefault = checkFile('src/a.tsx', '<div className="cds--button rds-card" />\n', { dsNames: new Set() });
  assert.deepEqual(byDefault.map((p) => p.rule), []);
  assert.deepEqual(rules('src/a.tsx', '<div className="cds--button" />\n'), ['ds-strict-class']);
  const plainHtml = checkFile('src/a.tsx', '<div className="cds--button" />\n', { prefixes: ['rds-', 'rk-'] });
  assert.deepEqual(plainHtml.map((p) => p.rule), ['ds-strict-class']);
});
