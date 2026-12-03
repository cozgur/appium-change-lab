import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { computeVerdict } from '../src/matrix.ts';
import { serializeNormalized, type NormalizedLine } from '../src/normalize/normalize.ts';
import type { CellName } from '../src/verdict/verdict.ts';
import { error, header, x } from './fixtures/traces.ts';

function trace(stack: 'a' | 'b', status: number, err: string): NormalizedLine[] {
  return [header(stack), x(1, 'POST', '/session', status, error(err, 'm'), { capabilities: { firstMatch: [] } })];
}

function writeRuns(dir: string, cell: CellName, statuses: ('pass' | 'fail')[], lines: (run: number) => NormalizedLine[]): void {
  statuses.forEach((status, i) => {
    const runDir = join(dir, cell, `run-${i + 1}`);
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, 'trace.normalized.jsonl'), serializeNormalized(lines(i + 1)));
    writeFileSync(join(runDir, 'server.log'), 'log');
    writeFileSync(join(runDir, 'result.json'), JSON.stringify({
      status,
      files: { serverLog: 'server.log', trace: 'trace.jsonl', normalizedTrace: 'trace.normalized.jsonl' },
    }));
  });
}

const five = (s: 'pass' | 'fail') => [s, s, s, s, s];

test('computeVerdict: all pass with a cross-stack response divergence -> behaviour change, with evidence paths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acl-matrix-'));
  writeRuns(dir, 'old-a', five('pass'), () => trace('a', 500, 'session not created'));
  writeRuns(dir, 'new-a', five('pass'), () => trace('a', 500, 'session not created'));
  writeRuns(dir, 'old-b', five('pass'), () => trace('b', 400, 'invalid argument'));
  writeRuns(dir, 'new-b', five('pass'), () => trace('b', 400, 'invalid argument'));
  const v = computeVerdict(dir, 'firstmatch-empty', { old: 'system-settings', new: 'system-settings' });
  assert.equal(v.verdict, 'no regression, behaviour change');
  assert.equal(v.primaryComparison, 'stack@old');
  assert.deepEqual(
    [v.firstDivergence?.label, v.firstDivergence?.field, v.firstDivergence?.index, v.firstDivergence?.left, v.firstDivergence?.right],
    ['response divergence', 'status', 1, 500, 400],
  );
  assert.equal(v.firstDivergence?.evidence['old-a.normalizedTrace'], join('old-a', 'run-1', 'trace.normalized.jsonl'));
  assert.equal(v.firstDivergence?.evidence['old-b.serverLog'], join('old-b', 'run-1', 'server.log'));
  assert.equal(v.cells['old-a'].status, 'stable pass');
  assert.equal(v.cells['old-a'].traceConsistent, true);
  assert.equal(v.comparisons['build@a'].comparable && v.comparisons['build@a'].identical, true);
  assert.ok(v.differingVariables.some((d) => d.name === 'package.appium'));
  assert.deepEqual(v.warnings, []);
});

test('computeVerdict: an unstable cell gives flaky with its failure rate', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acl-matrix-'));
  const same = () => trace('a', 500, 'e');
  writeRuns(dir, 'old-a', five('pass'), same);
  writeRuns(dir, 'old-b', ['pass', 'fail', 'pass', 'pass', 'pass'], () => trace('b', 500, 'e'));
  writeRuns(dir, 'new-a', five('pass'), same);
  writeRuns(dir, 'new-b', five('pass'), () => trace('b', 500, 'e'));
  const v = computeVerdict(dir, 's', { old: 'o', new: 'n' });
  assert.equal(v.verdict, 'flaky');
  assert.deepEqual(v.failureRates, { 'old-b': 0.2 });
});

test('computeVerdict: runs of one cell with different traces are flagged', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acl-matrix-'));
  writeRuns(dir, 'old-a', five('pass'), (r) => trace('a', r === 3 ? 501 : 500, 'e'));
  for (const c of ['old-b', 'new-a', 'new-b'] as const) writeRuns(dir, c, five('pass'), () => trace(c.endsWith('a') ? 'a' : 'b', 500, 'e'));
  const v = computeVerdict(dir, 's', { old: 'o', new: 'n' });
  assert.equal(v.cells['old-a'].traceConsistent, false);
  assert.match(v.warnings.join(), /old-a: normalized traces differ between runs/);
});
