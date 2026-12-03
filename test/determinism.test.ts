import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkDeterminism } from '../src/determinism.ts';

function layout(cells: Record<string, Record<string, string | null>>): string {
  const dir = mkdtempSync(join(tmpdir(), 'acl-det-'));
  for (const [cell, runs] of Object.entries(cells)) {
    for (const [run, text] of Object.entries(runs)) {
      const runDir = join(dir, 'smoke', cell, run);
      mkdirSync(runDir, { recursive: true });
      if (text !== null) writeFileSync(join(runDir, 'trace.normalized.jsonl'), text);
    }
  }
  return dir;
}

test('identical normalized traces pass; direct runs without a trace are ignored', () => {
  const dir = layout({ a: { 'proxy-1': 'h\nx\n', 'proxy-2': 'h\nx\n', 'direct-1': null } });
  const [cell] = checkDeterminism(dir);
  assert.equal(cell?.identical, true);
  assert.deepEqual(cell?.runs, ['proxy-1', 'proxy-2']);
});

test('a differing run is reported with the first differing line', () => {
  const dir = layout({ b: { 'proxy-1': 'h\nx\ny\n', 'proxy-2': 'h\nx\nz\n' } });
  const [cell] = checkDeterminism(dir);
  assert.equal(cell?.identical, false);
  assert.deepEqual(cell?.firstDifference, { against: 'proxy-2', line: 3, expected: 'y', actual: 'z' });
});

test('a trace that is a prefix of another still counts as different', () => {
  const dir = layout({ a: { 'proxy-1': 'h\nx\n', 'proxy-2': 'h\nx\nextra\n' } });
  const [cell] = checkDeterminism(dir);
  assert.equal(cell?.identical, false);
  assert.equal(cell?.firstDifference?.line, 3);
});

test('fewer than two proxied runs is a problem, not a pass', () => {
  const dir = layout({ a: { 'proxy-1': 'h\n' } });
  const [cell] = checkDeterminism(dir);
  assert.equal(cell?.identical, false);
  assert.match(cell?.problem ?? '', /at least 2/);
});
