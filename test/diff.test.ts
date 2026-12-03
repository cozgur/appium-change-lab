import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { diffTraces, type DiffResult, type IgnoreRule } from '../src/diff/diff.ts';
import { IGNORE_RULES_FILE, loadIgnoreRules } from '../src/diff/ignore-rules.ts';
import { parseRawJson, shapeOf } from '../src/json/raw-json.ts';
import { body, error, header, smoke, x } from './fixtures/traces.ts';

function ok(r: ReturnType<typeof diffTraces>): DiffResult {
  assert.equal(r.comparable, true);
  return r as DiffResult;
}

test('identical traces (headers differ only in stack) have no divergence', () => {
  const r = ok(diffTraces(smoke('a'), smoke('b')));
  assert.equal(r.identical, true);
  assert.equal(r.firstDivergence, undefined);
});

test('response divergence on status, error and message: first field is status', () => {
  const left = [header('a'), x(1, 'POST', '/session', 500, error('session not created', 'm1'), { capabilities: { firstMatch: [] } })];
  const right = [header('b'), x(1, 'POST', '/session', 400, error('invalid argument', 'm2'), { capabilities: { firstMatch: [] } })];
  const r = ok(diffTraces(left, right));
  assert.equal(r.firstDivergence?.label, 'response divergence');
  assert.equal(r.firstDivergence?.field, 'status');
  assert.deepEqual([r.firstDivergence?.left, r.firstDivergence?.right], [500, 400]);
  assert.equal(r.firstDivergence?.index, 1);
});

test('same status, different W3C error code -> error field', () => {
  const r = ok(diffTraces(
    [header('a'), x(1, 'GET', '/p', 404, error('no such element', 'm'))],
    [header('b'), x(1, 'GET', '/p', 404, error('stale element reference', 'm'))],
  ));
  assert.equal(r.firstDivergence?.field, 'error');
});

test('same error code, different message -> message field', () => {
  const r = ok(diffTraces(
    [header('a'), x(1, 'GET', '/p', 400, error('invalid argument', 'old text'))],
    [header('b'), x(1, 'GET', '/p', 400, error('invalid argument', 'new text'))],
  ));
  assert.equal(r.firstDivergence?.field, 'message');
});

test('primitive values compare exactly', () => {
  const r = ok(diffTraces(smoke('a'), smoke('b', (e) => { e[1]!.response = body({ value: 'com.android.launcher' }); })));
  assert.equal(r.firstDivergence?.field, 'value');
  assert.equal(r.firstDivergence?.index, 2);
  assert.deepEqual([r.firstDivergence?.left, r.firstDivergence?.right], ['"com.android.settings"', '"com.android.launcher"']);
});

test('primitive literals compare as written: 5000 vs 5000.0 diverge', () => {
  const r = ok(diffTraces(
    [header('a'), x(1, 'GET', '/t', 200, '{"value":5000}')],
    [header('b'), x(1, 'GET', '/t', 200, '{"value":5000.0}')],
  ));
  assert.equal(r.firstDivergence?.field, 'value');
});

test('object values compare by shape: same keys and types pass, a new key diverges', () => {
  const caps = (v: object) => body({ value: { sessionId: '<session>', capabilities: v } });
  const sameShape = ok(diffTraces(smoke('a'), smoke('b', (e) => { e[0]!.response = caps({ platformName: 'android', newCommandTimeout: 60 }); })));
  assert.equal(sameShape.firstDivergence, undefined);
  const newKey = ok(diffTraces(smoke('a'), smoke('b', (e) => { e[0]!.response = caps({ platformName: 'Android', newCommandTimeout: 120, extra: 1 }); })));
  assert.equal(newKey.firstDivergence?.field, 'value-shape');
});

test('inside objects, an integer literal and a decimal literal are different shapes', () => {
  const r = ok(diffTraces(
    [header('a'), x(1, 'GET', '/t', 200, '{"value":{"implicit":5000}}')],
    [header('b'), x(1, 'GET', '/t', 200, '{"value":{"implicit":5000.0}}')],
  ));
  assert.equal(r.firstDivergence?.field, 'value-shape');
});

test('array length is part of the shape', () => {
  const r = ok(diffTraces(smoke('a'), smoke('b', (e) => { e[2]!.response = body({ value: [] }); })));
  assert.equal(r.firstDivergence?.field, 'value-shape');
});

test('non-JSON response bodies are compared exactly', () => {
  const r = ok(diffTraces(
    [header('a'), x(1, 'GET', '/', 404, 'Cannot GET /')],
    [header('b'), x(1, 'GET', '/', 404, '<html>404</html>')],
  ));
  assert.equal(r.firstDivergence?.field, 'body');
});

test('request divergence: method, path, headers or body', () => {
  const path = ok(diffTraces(smoke('a'), smoke('b', (e) => { e[3]!.path = '/session/<session>/element/<el:1>/enabled'; })));
  assert.equal(path.firstDivergence?.label, 'request divergence');
  assert.equal(path.firstDivergence?.field, 'path');
  const reqBody = ok(diffTraces(smoke('a'), smoke('b', (e) => { e[2]!.request = body({ using: 'id', value: 'x' }); })));
  assert.equal(reqBody.firstDivergence?.field, 'request-body');
  const method = ok(diffTraces(smoke('a'), smoke('b', (e) => { e[4]!.method = 'GET'; })));
  assert.equal(method.firstDivergence?.field, 'method');
  const headers = ok(diffTraces(smoke('a'), smoke('b', (e) => { e[1]!.requestHeaders = { 'content-type': ['application/json'], origin: ['http://x'] }; })));
  assert.equal(headers.firstDivergence?.field, 'request-headers');
});

test('a missing exchange is a request divergence', () => {
  const r = ok(diffTraces(smoke('a'), smoke('b', (e) => { e.pop(); })));
  assert.equal(r.firstDivergence?.label, 'request divergence');
  assert.equal(r.firstDivergence?.field, 'missing-exchange');
  assert.equal(r.firstDivergence?.index, 5);
  assert.equal(r.firstDivergence?.right, null);
});

test('request divergence comes before response divergence on the same exchange', () => {
  const r = ok(diffTraces(
    [header('a'), x(1, 'POST', '/p', 200, { value: 1 }, { a: 1 })],
    [header('b'), x(1, 'POST', '/p', 500, { value: 2 }, { a: 2 })],
  ));
  assert.equal(r.firstDivergence?.field, 'request-body');
});

const ignoreStatus: IgnoreRule = {
  id: 'session-status',
  reason: 'synthetic test rule',
  method: 'POST',
  path: '^/session$',
  field: 'status',
  evidence: { left: 500, right: 400 },
};

test('ignored differences are listed with their reason and the search continues', () => {
  const left = [header('a'), x(1, 'POST', '/session', 500, error('e', 'm')), x(2, 'GET', '/q', 200, { value: 1 })];
  const right = [header('b'), x(1, 'POST', '/session', 400, error('e', 'm')), x(2, 'GET', '/q', 200, { value: 2 })];
  const r = ok(diffTraces(left, right, [ignoreStatus]));
  assert.deepEqual(r.ignored.map((i) => [i.index, i.field, i.rule, i.reason]), [[1, 'status', 'session-status', 'synthetic test rule']]);
  assert.equal(r.firstDivergence?.index, 2);
  assert.equal(r.identical, false);
});

test('a trace with only ignored differences has no divergence but is not identical', () => {
  const left = [header('a'), x(1, 'POST', '/session', 500, error('e', 'm'))];
  const right = [header('b'), x(1, 'POST', '/session', 400, error('e', 'm'))];
  const r = ok(diffTraces(left, right, [ignoreStatus]));
  assert.equal(r.firstDivergence, undefined);
  assert.equal(r.identical, false);
  assert.equal(r.ignored.length, 1);
});

test('different environment fingerprints are refused', () => {
  const r = diffTraces(smoke('a'), [header('b', { abi: 'arm64-v8a', systemImageRevision: '13' }), ...smoke('b').slice(1)]);
  assert.equal(r.comparable, false);
  assert.deepEqual(r.comparable === false ? r.fields : [], ['abi', 'systemImageRevision']);
});

test('serial and other non-identity fields do not block comparison', () => {
  const r = diffTraces(smoke('a'), [header('b', { serial: 'emulator-5556' }), ...smoke('b').slice(1)]);
  assert.equal(r.comparable, true);
});

test('shapeOf ignores key order, keeps duplicates, records types', () => {
  const text = '{"b":1,"a":[true,null,"s",1.5],"b":2}';
  assert.deepEqual(shapeOf(text, parseRawJson(text)), [
    ['a', ['boolean', 'null', 'string', 'decimal']],
    ['b', 'integer'],
    ['b', 'integer'],
  ]);
});

test('the repository ignore-rules file loads and is valid', () => {
  assert.ok(Array.isArray(loadIgnoreRules(IGNORE_RULES_FILE)));
});

test('ignore rules without reason or evidence are rejected', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acl-ign-'));
  const file = join(dir, 'rules.json');
  writeFileSync(file, JSON.stringify({ rules: [{ id: 'x', field: 'status', evidence: { left: 1, right: 2 } }] }));
  assert.throws(() => loadIgnoreRules(file), /reason is required/);
  writeFileSync(file, JSON.stringify({ rules: [{ id: 'x', reason: 'r', field: 'status' }] }));
  assert.throws(() => loadIgnoreRules(file), /evidence/);
});
