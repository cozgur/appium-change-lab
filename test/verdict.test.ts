import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffTraces } from '../src/diff/diff.ts';
import { cellStatus, decideVerdict, type CellName, type CellSummary } from '../src/verdict/verdict.ts';
import { error, header, smoke, x } from './fixtures/traces.ts';

const PASS = cellStatus(5, 5);
const FAIL = cellStatus(0, 5);
const FLAKY = cellStatus(3, 5);

const identical = { old: diffTraces(smoke('a'), smoke('b')), new: diffTraces(smoke('a'), smoke('b')) };

function cells(oldA: CellSummary, oldB: CellSummary, newA: CellSummary, newB: CellSummary): Record<CellName, CellSummary> {
  return { 'old-a': oldA, 'old-b': oldB, 'new-a': newA, 'new-b': newB };
}

test('cellStatus: 5/5 stable pass, 0/5 stable fail, otherwise unstable', () => {
  assert.equal(cellStatus(5, 5).status, 'stable pass');
  assert.equal(cellStatus(0, 5).status, 'stable fail');
  for (const p of [1, 2, 3, 4]) assert.equal(cellStatus(p, 5).status, 'unstable');
  assert.equal(cellStatus(4, 5).failureRate, 0.2);
});

test('row: pass pass fail fail -> app regression (build@a)', () => {
  const r = decideVerdict({ cells: cells(PASS, PASS, FAIL, FAIL), stackDiffs: identical });
  assert.equal(r.verdict, 'app regression');
  assert.equal(r.primaryComparison, 'build@a');
});

test('row: pass fail pass fail -> stack regression (stack@old)', () => {
  const r = decideVerdict({ cells: cells(PASS, FAIL, PASS, FAIL), stackDiffs: identical });
  assert.equal(r.verdict, 'stack regression');
  assert.equal(r.primaryComparison, 'stack@old');
});

test('row: pass pass pass fail -> interaction (stack@new)', () => {
  const r = decideVerdict({ cells: cells(PASS, PASS, PASS, FAIL), stackDiffs: identical });
  assert.equal(r.verdict, 'interaction');
  assert.equal(r.primaryComparison, 'stack@new');
});

test('row: all pass, A/B traces diverge -> no regression, behaviour change', () => {
  const left = [header('a'), x(1, 'POST', '/session', 500, error('session not created', 'm'))];
  const right = [header('b'), x(1, 'POST', '/session', 400, error('invalid argument', 'm'))];
  const diverging = diffTraces(left, right);
  const r = decideVerdict({ cells: cells(PASS, PASS, PASS, PASS), stackDiffs: { old: diverging, new: diverging } });
  assert.equal(r.verdict, 'no regression, behaviour change');
  assert.equal(r.primaryComparison, 'stack@old');
});

test('behaviour change seen only on the new build points at stack@new', () => {
  const left = [header('a'), x(1, 'GET', '/p', 200, { value: 1 })];
  const right = [header('b'), x(1, 'GET', '/p', 200, { value: 2 })];
  const r = decideVerdict({ cells: cells(PASS, PASS, PASS, PASS), stackDiffs: { old: identical.old, new: diffTraces(left, right) } });
  assert.equal(r.verdict, 'no regression, behaviour change');
  assert.equal(r.primaryComparison, 'stack@new');
});

test('row: all pass, traces identical -> no regression', () => {
  const r = decideVerdict({ cells: cells(PASS, PASS, PASS, PASS), stackDiffs: identical });
  assert.equal(r.verdict, 'no regression');
  assert.equal(r.primaryComparison, null);
});

test('row: old+A fail -> invalid baseline, whatever the other cells are', () => {
  for (const others of [[PASS, PASS, PASS], [FAIL, FAIL, FAIL], [FLAKY, PASS, FAIL]] as const) {
    const r = decideVerdict({ cells: cells(FAIL, ...others), stackDiffs: identical });
    assert.equal(r.verdict, 'invalid baseline');
  }
});

test('row: any unstable cell -> flaky, with the failure rate of each unstable cell', () => {
  const r = decideVerdict({ cells: cells(PASS, FLAKY, PASS, cellStatus(1, 5)), stackDiffs: identical });
  assert.equal(r.verdict, 'flaky');
  assert.deepEqual(r.failureRates, { 'old-b': 0.4, 'new-b': 0.8 });
});

test('an unstable baseline is flaky, not an invalid baseline', () => {
  const r = decideVerdict({ cells: cells(FLAKY, PASS, PASS, PASS), stackDiffs: identical });
  assert.equal(r.verdict, 'flaky');
});

test('row: anything else -> inconclusive', () => {
  for (const c of [
    cells(PASS, FAIL, FAIL, FAIL),
    cells(PASS, FAIL, PASS, PASS),
    cells(PASS, PASS, FAIL, PASS),
    cells(PASS, FAIL, FAIL, PASS),
  ]) {
    assert.equal(decideVerdict({ cells: c, stackDiffs: identical }).verdict, 'inconclusive');
  }
});

test('all-pass rows refuse to decide when stacks are not comparable', () => {
  const incomparable = diffTraces(smoke('a'), [header('b', { abi: 'arm64-v8a' }), ...smoke('b').slice(1)]);
  assert.throws(
    () => decideVerdict({ cells: cells(PASS, PASS, PASS, PASS), stackDiffs: { old: incomparable, new: identical.new } }),
    /cannot compare stacks/,
  );
});
