import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeTrace, serializeNormalized, W3C_ELEMENT_KEY, type NormalizedExchange } from '../src/normalize/normalize.ts';
import type { Exchange, TraceHeader, TraceLine } from '../src/trace/types.ts';

const SESSION = '6106b99c-e10c-48b7-8d3b-6504a9c1ffc2';
const EL1 = '00000000-0000-0011-ffff-ffff0000002a';
const EL2 = '00000000-0000-0011-ffff-ffff0000002b';
const W3C = 'element-6066-11e4-a52e-4f735466cecf';

const header: TraceHeader = {
  type: 'header',
  traceVersion: 1,
  scenario: 'unit',
  stack: {
    id: 'a',
    appiumHome: 'stacks/a',
    node: '24.22.2',
    client: { webdriverio: '10.2.0' },
    packages: { appium: ['3.9.1'] },
    lockfileSha256: 'x',
  },
  environment: {
    abi: 'x86_64',
    apiLevel: '34',
    androidRelease: '14',
    systemImage: 'android-34;google_apis;x86_64',
    systemImageRevision: '14',
    buildFingerprint: 'fp',
    buildType: 'userdebug',
    buildTags: 'dev-keys',
    hasPlayStore: false,
    serial: 'emulator-5554',
  },
  endpoints: { proxy: '127.0.0.1:51234', server: '127.0.0.1:4723' },
};

let seq = 0;
/** Bodies given as strings are kept verbatim; other values are JSON.stringify'd. */
function ex(method: string, path: string, req: unknown, status: number, res: unknown, extra: Partial<Exchange> = {}): Exchange {
  const text = (v: unknown) => (typeof v === 'string' ? v : v === undefined ? '' : JSON.stringify(v));
  return {
    type: 'exchange',
    seq: ++seq,
    method,
    path,
    requestHeaders: { 'content-type': ['application/json'] },
    requestBody: { encoding: 'utf8', text: text(req) },
    status,
    responseBody: { encoding: 'utf8', text: text(res) },
    startTime: new Date(1_800_000_000_000 + seq).toISOString(),
    durationMs: 10 + seq,
    ...extra,
  };
}

function newSession(id = SESSION): Exchange {
  return ex('POST', '/session', { capabilities: { alwaysMatch: { platformName: 'Android' } } }, 200, {
    value: { sessionId: id, capabilities: { platformName: 'Android', systemPort: 8200 } },
  });
}

function exchanges(lines: TraceLine[], h: TraceHeader = header): NormalizedExchange[] {
  return normalizeTrace([h, ...lines]).filter((l): l is NormalizedExchange => l.type === 'exchange');
}

const reqText = (e?: NormalizedExchange) => e?.request.text;
const resText = (e?: NormalizedExchange) => e?.response.text;

test('N1: session id from New Session is replaced in paths and bodies', () => {
  const [, cmd] = exchanges([
    newSession(),
    ex('POST', `/session/${SESSION}/execute/sync`, { script: 'mobile: x', args: [SESSION, `ws://h/session/${SESSION}`] }, 200, { value: null }),
  ]);
  assert.equal(cmd?.path, '/session/<session>/execute/sync');
  assert.equal(reqText(cmd), '{"script":"mobile: x","args":["<session>","ws://h/session/<session>"]}');
});

test('N1: legacy top-level sessionId is also recognized', () => {
  const [, cmd] = exchanges([
    ex('POST', '/session', {}, 200, { sessionId: SESSION, status: 0, value: {} }),
    ex('GET', `/session/${SESSION}/source`, undefined, 200, { value: '<hierarchy/>' }),
  ]);
  assert.equal(cmd?.path, '/session/<session>/source');
});

test('N2: element ids become <el:N> in first-seen order, everywhere', () => {
  const lines = exchanges([
    newSession(),
    ex('POST', `/session/${SESSION}/elements`, { using: 'xpath', value: '//a' }, 200, {
      value: [{ [W3C]: EL2 }, { [W3C]: EL1, ELEMENT: EL1 }],
    }),
    ex('GET', `/session/${SESSION}/element/${EL1}/displayed`, undefined, 200, { value: true }),
    ex('POST', `/session/${SESSION}/execute/sync`, { script: 's', args: [{ [W3C]: EL2 }] }, 200, { value: null }),
  ]);
  assert.equal(resText(lines[1]), `{"value":[{"${W3C}":"<el:1>"},{"${W3C}":"<el:2>","ELEMENT":"<el:2>"}]}`);
  assert.equal(lines[2]?.path, '/session/<session>/element/<el:2>/displayed');
  assert.equal(reqText(lines[3]), `{"script":"s","args":[{"${W3C}":"<el:1>"}]}`);
});

test('N2: the element key constant is the W3C spec value (not imported from the code under test)', () => {
  // https://www.w3.org/TR/webdriver2/#elements : the web element identifier.
  assert.equal(W3C_ELEMENT_KEY, 'element-6066-11e4-a52e-4f735466cecf');
});

test('N2: a short element id is replaced only at element positions, never inside other strings', () => {
  const lines = exchanges([
    ex('POST', '/session', {}, 200, { value: { sessionId: SESSION, capabilities: { platformVersion: '14', appiumVersion: '3.9.1' } } }),
    ex('POST', `/session/${SESSION}/element`, { using: 'id', value: 'x' }, 200, { value: { [W3C]: '1' } }),
    ex('GET', `/session/${SESSION}/element/1/text`, undefined, 200, { value: 'item 1 of 14' }),
  ]);
  assert.equal(resText(lines[0]), '{"value":{"sessionId":"<session>","capabilities":{"platformVersion":"14","appiumVersion":"3.9.1"}}}');
  assert.equal(resText(lines[1]), `{"value":{"${W3C}":"<el:1>"}}`);
  assert.equal(lines[2]?.path, '/session/<session>/element/<el:1>/text');
  assert.equal(resText(lines[2]), '{"value":"item 1 of 14"}');
});

test('N3: proxy and server host:port become placeholders at boundaries only; other ports stay', () => {
  const lines = normalizeTrace([
    header,
    newSession(),
    ex('GET', `/session/${SESSION}/url`, undefined, 200, {
      value: 'ws://127.0.0.1:4723/bidi | 127.0.0.1:51234 | 127.0.0.1:8200 | 127.0.0.1:47230 | 10.127.0.0.1:4723',
    }),
  ]);
  assert.deepEqual((lines[0] as TraceHeader).endpoints, { proxy: '<proxy>', server: '<server>' });
  assert.equal(
    resText(lines[2] as NormalizedExchange),
    '{"value":"ws://<server>/bidi | <proxy> | 127.0.0.1:8200 | 127.0.0.1:47230 | 10.127.0.0.1:4723"}',
  );
  assert.equal(resText(lines[1] as NormalizedExchange), '{"value":{"sessionId":"<session>","capabilities":{"platformName":"Android","systemPort":8200}}}');
});

test('N3: recorded request headers are normalized too (Origin carrying the proxy address)', () => {
  const [line] = exchanges([{ ...newSession(), requestHeaders: { origin: ['http://127.0.0.1:51234'], 'content-type': ['a', 'b'] } }]);
  assert.deepEqual(line?.requestHeaders, { origin: ['http://<proxy>'], 'content-type': ['a', 'b'] });
});

test('N4: startTime and durationMs are dropped; nothing else is', () => {
  const [line] = exchanges([newSession()]);
  assert.ok(line);
  assert.deepEqual(Object.keys(line), ['type', 'seq', 'method', 'path', 'requestHeaders', 'request', 'status', 'response']);
});

test('N4: two traces that differ only in timing normalize to identical bytes', () => {
  seq = 100;
  const a = [header, newSession(), ex('GET', `/session/${SESSION}/source`, undefined, 200, { value: 'x' })];
  const b = a.map((l) => (l.type === 'exchange' ? { ...l, startTime: '2030-01-01T00:00:00.000Z', durationMs: 999 } : l));
  assert.equal(serializeNormalized(normalizeTrace(a)), serializeNormalized(normalizeTrace(b)));
});

test('N5: screenshot payloads (window and element) become <screenshot>', () => {
  const lines = exchanges([
    newSession(),
    ex('GET', `/session/${SESSION}/screenshot`, undefined, 200, { value: 'iVBORw0KGgo=' }),
    ex('GET', `/session/${SESSION}/element/${EL1}/screenshot`, undefined, 200, { value: 'iVBORw0KGgo=' }),
  ]);
  assert.equal(resText(lines[1]), '{"value":"<screenshot>"}');
  assert.equal(resText(lines[2]), '{"value":"<screenshot>"}');
});

test('N6: page source becomes <source>', () => {
  const [, src] = exchanges([newSession(), ex('GET', `/session/${SESSION}/source`, undefined, 200, { value: '<hierarchy/>' })]);
  assert.equal(resText(src), '{"value":"<source>"}');
});

test('N5/N6: error responses on those routes are not masked (only the stacktrace)', () => {
  const [, src] = exchanges([
    newSession(),
    ex('GET', `/session/${SESSION}/source`, undefined, 404, { value: { error: 'invalid session id', message: 'gone', stacktrace: 'at x' } }),
  ]);
  assert.equal(resText(src), '{"value":{"error":"invalid session id","message":"gone","stacktrace":"<stacktrace>"}}');
});

test('N7: stacktrace is masked, error and message are kept', () => {
  const [, err] = exchanges([
    newSession(),
    ex('POST', `/session/${SESSION}/timeouts`, { implicit: '5000' }, 400, {
      value: { error: 'invalid argument', message: `bad value in session ${SESSION}`, stacktrace: 'Error: x\n at y' },
    }),
  ]);
  assert.equal(err?.status, 400);
  assert.equal(resText(err), '{"value":{"error":"invalid argument","message":"bad value in session <session>","stacktrace":"<stacktrace>"}}');
});

test('bodies are edited in place, never re-serialized: number literals, escapes, whitespace, duplicates, key order', () => {
  const variants = [
    '{"value":{"implicit":5000}}',
    '{"value":{"implicit":5000.0}}',
    '{"value":{"implicit":5e3}}',
    '{\n  "value": {"implicit": 5000}\n}',
    '{"value":"\\u00e9"}',
    '{"value":"é"}',
    '{"value":1,"value":2}',
    '{"value":{"2":"b","1":"a"}}',
    '{"value":9007199254740993}',
  ];
  const lines = exchanges([newSession(), ...variants.map((v) => ex('GET', `/session/${SESSION}/timeouts`, undefined, 200, v))]);
  assert.deepEqual(lines.slice(1).map(resText), variants);
});

test('non-JSON and malformed bodies are kept as text; non-UTF-8 stays base64', () => {
  const lines = exchanges([
    newSession(),
    ex('POST', `/session/${SESSION}/timeouts`, '{"implicit": 5000', 400, 'Bad Request'),
    ex('POST', `/session/${SESSION}/x`, undefined, 200, { value: null }, { requestBody: { encoding: 'base64', text: '//79' } }),
  ]);
  assert.deepEqual(lines[1]?.request, { encoding: 'utf8', text: '{"implicit": 5000', json: false });
  assert.deepEqual(lines[1]?.response, { encoding: 'utf8', text: 'Bad Request', json: false });
  assert.deepEqual(lines[2]?.request, { encoding: 'base64', text: '//79', json: false });
});

test('version strings and capability values are never changed', () => {
  const [s] = exchanges([
    ex('POST', '/session', { capabilities: { alwaysMatch: { 'appium:udid': 'emulator-5554' } } }, 200, {
      value: { sessionId: SESSION, capabilities: { platformVersion: '14', deviceUDID: 'emulator-5554' } },
    }),
  ]);
  assert.equal(reqText(s), '{"capabilities":{"alwaysMatch":{"appium:udid":"emulator-5554"}}}');
  assert.equal(resText(s), '{"value":{"sessionId":"<session>","capabilities":{"platformVersion":"14","deviceUDID":"emulator-5554"}}}');
});

test('lines are ordered by seq even if the raw trace is not', () => {
  seq = 200;
  const s = newSession();
  const c = ex('GET', `/session/${SESSION}/source`, undefined, 200, { value: 'x' });
  const lines = normalizeTrace([header, c, s]);
  assert.deepEqual(lines.slice(1).map((l) => (l as NormalizedExchange).seq), [s.seq, c.seq]);
});

test('proxyError is kept, with ids normalized', () => {
  const [, e] = exchanges([newSession(), ex('GET', `/session/${SESSION}/x`, undefined, 0, '', { proxyError: `client closed ${SESSION}` })]);
  assert.equal(e?.proxyError, 'client closed <session>');
  assert.equal(e?.status, 0);
});
