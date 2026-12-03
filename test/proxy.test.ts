import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BodyReader } from '../src/proxy/http1.ts';
import { encodeBody, startRecordingProxy, type RecordingProxy } from '../src/proxy/recording-proxy.ts';
import type { BidiOpened, Exchange, TraceHeader, TraceLine } from '../src/trace/types.ts';

/**
 * The upstream is a raw TCP server so tests see the exact bytes the proxy sends, and can
 * answer with exact bytes (no Date header, close-delimited bodies, interim responses...).
 */
type Responder = (request: Buffer, socket: Socket) => void;

async function rawUpstream(respond: Responder): Promise<{ port: number; received: Buffer[]; close(): Promise<void> }> {
  const received: Buffer[] = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer((s) => {
    sockets.add(s);
    let buf = Buffer.alloc(0);
    s.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      received.push(d);
      respond(buf, s);
    });
    s.on('error', () => {});
    s.on('close', () => sockets.delete(s));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return {
    port: (server.address() as AddressInfo).port,
    received,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

function header(server: string): Omit<TraceHeader, 'endpoints'> & { endpoints: { server: string } } {
  return {
    type: 'header',
    traceVersion: 1,
    scenario: 'proxy-unit',
    stack: { id: 'a', appiumHome: 'stacks/a', node: '24.22.2', client: {}, packages: {}, lockfileSha256: '' },
    environment: {
      abi: '', apiLevel: '', androidRelease: '', systemImage: '', systemImageRevision: '', buildFingerprint: '',
      buildType: '', buildTags: '', hasPlayStore: false, serial: '',
    },
    endpoints: { server },
  };
}

async function withProxy(port: number, fn: (p: RecordingProxy) => Promise<void>): Promise<TraceLine[]> {
  const traceFile = join(mkdtempSync(join(tmpdir(), 'acl-proxy-')), 'trace.jsonl');
  const proxy = await startRecordingProxy({ upstream: { host: '127.0.0.1', port }, traceFile, header: header(`127.0.0.1:${port}`) });
  try {
    await fn(proxy);
  } finally {
    await proxy.close();
  }
  return readFileSync(traceFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as TraceLine);
}

/** Sends bytes over a raw socket and collects everything the proxy returns until it closes. */
function rawClient(port: number, request: string | Buffer, opts: { endAfterMs?: number } = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const s = connect(port, '127.0.0.1', () => s.write(request));
    const chunks: Buffer[] = [];
    s.on('data', (c: Buffer) => chunks.push(c));
    s.on('close', () => resolve(Buffer.concat(chunks)));
    s.on('error', reject);
    if (opts.endAfterMs !== undefined) setTimeout(() => s.destroy(), opts.endAfterMs);
  });
}

const exchangesOf = (t: TraceLine[]) => t.filter((l): l is Exchange => l.type === 'exchange');
const OK_EMPTY = 'HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n';

test('request bytes reach the server unchanged except the Host value: nothing is added', async () => {
  // No Content-Length, no Transfer-Encoding, no Connection header: Node's HTTP client would add some.
  const up = await rawUpstream((req, s) => {
    if (req.includes('\r\n\r\n')) s.end(OK_EMPTY);
  });
  await withProxy(up.port, async (p) => {
    await rawClient(p.port, 'POST /session/x/timeouts HTTP/1.1\r\nHost: client-side:1\r\nContent-Type: application/json\r\nX-B:  2\r\n\r\n');
  });
  await up.close();
  assert.equal(
    Buffer.concat(up.received).toString('latin1'),
    `POST /session/x/timeouts HTTP/1.1\r\nHost: 127.0.0.1:${up.port}\r\nContent-Type: application/json\r\nX-B:  2\r\n\r\n`,
  );
});

test('response bytes reach the client unchanged: no Date, no re-chunking of a close-delimited body', async () => {
  const response = 'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{"value":{"implicit":5000.0}}';
  const up = await rawUpstream((req, s) => {
    if (req.includes('\r\n\r\n')) s.end(response);
  });
  let got: Buffer = Buffer.alloc(0);
  const trace = await withProxy(up.port, async (p) => {
    got = await rawClient(p.port, 'GET /session/x/timeouts HTTP/1.1\r\nHost: h\r\n\r\n');
  });
  await up.close();
  assert.equal(got.toString('latin1'), response);
  assert.deepEqual(exchangesOf(trace)[0]?.responseBody, { encoding: 'utf8', text: '{"value":{"implicit":5000.0}}' });
});

test('malformed JSON and non-object bodies are forwarded byte-for-byte and recorded raw', async () => {
  const up = await rawUpstream((req, s) => {
    if (/\r\n\r\n[\s\S]*$/.test(req.toString('latin1')) && req.toString('latin1').endsWith('5000')) s.end(OK_EMPTY);
  });
  const body = '{"implicit": 5000';
  const request = `POST /bad HTTP/1.1\r\nHost: h\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`;
  const trace = await withProxy(up.port, async (p) => {
    await rawClient(p.port, request);
  });
  await up.close();
  assert.equal(Buffer.concat(up.received).toString('latin1'), request.replace('Host: h', `Host: 127.0.0.1:${up.port}`));
  const ex = exchangesOf(trace)[0];
  assert.deepEqual(ex?.requestBody, { encoding: 'utf8', text: body });
  assert.deepEqual(ex?.requestHeaders['content-type'], ['application/json']);
});

test('a chunked request is forwarded with its framing and recorded de-chunked', async () => {
  const request = 'POST /c HTTP/1.1\r\nHost: h\r\nTransfer-Encoding: chunked\r\n\r\n4\r\n{"a"\r\n3\r\n:1}\r\n0\r\n\r\n';
  const up = await rawUpstream((req, s) => {
    if (req.toString('latin1').endsWith('0\r\n\r\n')) s.end(OK_EMPTY);
  });
  const trace = await withProxy(up.port, async (p) => {
    await rawClient(p.port, request);
  });
  await up.close();
  assert.equal(Buffer.concat(up.received).toString('latin1'), request.replace('Host: h', `Host: 127.0.0.1:${up.port}`));
  assert.deepEqual(exchangesOf(trace)[0]?.requestBody, { encoding: 'utf8', text: '{"a":1}' });
});

test('Origin is forwarded and recorded; duplicate content-type values are all recorded', async () => {
  const up = await rawUpstream((req, s) => {
    if (req.includes('\r\n\r\n{}')) s.end(OK_EMPTY);
  });
  const request = 'POST /x HTTP/1.1\r\nHost: h\r\nOrigin: http://evil.example\r\nContent-Type: application/json\r\nContent-Type: text/plain\r\nContent-Length: 2\r\n\r\n{}';
  const trace = await withProxy(up.port, async (p) => {
    await rawClient(p.port, request);
  });
  await up.close();
  assert.match(Buffer.concat(up.received).toString('latin1'), /\r\nOrigin: http:\/\/evil\.example\r\n/);
  assert.deepEqual(exchangesOf(trace)[0]?.requestHeaders, {
    'content-type': ['application/json', 'text/plain'],
    origin: ['http://evil.example'],
  });
});

test('keep-alive: HEAD (Content-Length but no body), 204, and a normal response on one connection', async () => {
  let n = 0;
  const up = await rawUpstream((req, s) => {
    const count = (req.toString('latin1').match(/\r\n\r\n/g) ?? []).length;
    while (n < count) {
      n++;
      if (n === 1) s.write('HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n');
      if (n === 2) s.write('HTTP/1.1 204 No Content\r\n\r\n');
      if (n === 3) s.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok');
    }
  });
  const trace = await withProxy(up.port, async (p) => {
    await rawClient(p.port, 'HEAD /a HTTP/1.1\r\nHost: h\r\n\r\nDELETE /b HTTP/1.1\r\nHost: h\r\n\r\nGET /c HTTP/1.1\r\nHost: h\r\n\r\n');
  });
  await up.close();
  assert.deepEqual(exchangesOf(trace).map((e) => [e.seq, e.method, e.path, e.status, e.responseBody.text, e.proxyError]), [
    [1, 'HEAD', '/a', 200, '', undefined],
    [2, 'DELETE', '/b', 204, '', undefined],
    [3, 'GET', '/c', 200, 'ok', undefined],
  ]);
});

test('interim 100 Continue is forwarded and the final response is recorded', async () => {
  const up = await rawUpstream((req, s) => {
    const t = req.toString('latin1');
    if (t.endsWith('\r\n\r\n') && !t.includes('{}')) s.write('HTTP/1.1 100 Continue\r\n\r\n');
    if (t.endsWith('{}')) s.end('HTTP/1.1 201 Created\r\nContent-Length: 0\r\n\r\n');
  });
  const trace = await withProxy(up.port, async (p) => {
    await new Promise<void>((resolve) => {
      const s = connect(p.port, '127.0.0.1', () => s.write('POST /x HTTP/1.1\r\nHost: h\r\nExpect: 100-continue\r\nContent-Length: 2\r\n\r\n'));
      s.on('data', (d: Buffer) => {
        if (d.toString().startsWith('HTTP/1.1 100')) s.write('{}');
      });
      s.on('close', () => resolve());
    });
  });
  await up.close();
  const ex = exchangesOf(trace)[0];
  assert.equal(ex?.status, 201);
  assert.equal(ex?.requestBody.text, '{}');
});

test('an accepted WebSocket upgrade is tunnelled and marked with its status and recorded headers', async () => {
  const up = await rawUpstream((req, s) => {
    const t = req.toString('latin1');
    if (t.endsWith('\r\n\r\n') && t.startsWith('GET /bidi')) s.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    else if (t.endsWith('ping')) s.write('pong');
  });
  let reply = '';
  const trace = await withProxy(up.port, async (p) => {
    reply = await new Promise<string>((resolve) => {
      const s = connect(p.port, '127.0.0.1', () => s.write('GET /bidi/abc HTTP/1.1\r\nHost: h\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nOrigin: http://o\r\n\r\n'));
      let buf = '';
      s.on('data', (d: Buffer) => {
        buf += d.toString('latin1');
        if (buf.includes('\r\n\r\n') && !buf.includes('pong') && !buf.endsWith('ping')) s.write('ping');
        if (buf.endsWith('pong')) {
          s.destroy();
          resolve(buf);
        }
      });
    });
  });
  await up.close();
  assert.match(reply, /^HTTP\/1.1 101[\s\S]*pong$/);
  const markers = trace.filter((l): l is BidiOpened => l.type === 'bidi-opened');
  assert.deepEqual(markers.map((m) => ({ ...m, startTime: 'x' })), [
    { type: 'bidi-opened', seq: 1, path: '/bidi/abc', status: 101, requestHeaders: { origin: ['http://o'] }, startTime: 'x' },
  ]);
  assert.equal(exchangesOf(trace).length, 0);
});

test('a rejected upgrade (403) is an ordinary exchange, not a bidi-opened marker', async () => {
  const up = await rawUpstream((req, s) => {
    if (req.includes('\r\n\r\n')) s.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 9\r\n\r\nforbidden');
  });
  const trace = await withProxy(up.port, async (p) => {
    await rawClient(p.port, 'GET /bidi/abc HTTP/1.1\r\nHost: h\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nOrigin: http://o\r\n\r\n');
  });
  await up.close();
  assert.equal(trace.some((l) => l.type === 'bidi-opened'), false);
  const ex = exchangesOf(trace)[0];
  assert.deepEqual([ex?.status, ex?.responseBody.text, ex?.requestHeaders.origin], [403, 'forbidden', ['http://o']]);
});

test('an exchange still in flight when the proxy closes is recorded, not lost', async () => {
  const up = await rawUpstream(() => {}); // never answers
  const traceFile = join(mkdtempSync(join(tmpdir(), 'acl-proxy-')), 'trace.jsonl');
  const proxy = await startRecordingProxy({ upstream: { host: '127.0.0.1', port: up.port }, traceFile, header: header('x') });
  const s = connect(proxy.port, '127.0.0.1', () => s.write('GET /hang HTTP/1.1\r\nHost: h\r\n\r\n'));
  s.on('error', () => {});
  await new Promise((r) => setTimeout(r, 100));
  await proxy.close();
  await up.close();
  const ex = exchangesOf(readFileSync(traceFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as TraceLine));
  assert.deepEqual(ex.map((e) => [e.path, e.status, e.proxyError]), [['/hang', 0, 'incomplete when the proxy was closed']]);
});

test('a client that disconnects mid-body is recorded with the partial body and an error', async () => {
  const up = await rawUpstream(() => {});
  const trace = await withProxy(up.port, async (p) => {
    await rawClient(p.port, 'POST /x HTTP/1.1\r\nHost: h\r\nContent-Length: 100\r\n\r\n{"partial"', { endAfterMs: 100 });
    await new Promise((r) => setTimeout(r, 50));
  });
  await up.close();
  const ex = exchangesOf(trace)[0];
  assert.equal(ex?.requestBody.text, '{"partial"');
  assert.match(ex?.proxyError ?? '', /client closed the connection/);
});

test('an early response does not truncate the recorded request body', async () => {
  const big = 'x'.repeat(300_000);
  const up = await rawUpstream((req, s) => {
    if (req.includes('\r\n\r\n') && !s.writableEnded) {
      s.write('HTTP/1.1 413 Payload Too Large\r\nContent-Length: 0\r\n\r\n');
      s.writableEnded || s.on('data', () => {});
    }
    if (req.length >= big.length) s.end();
  });
  const trace = await withProxy(up.port, async (p) => {
    await rawClient(p.port, `POST /big HTTP/1.1\r\nHost: h\r\nContent-Length: ${big.length}\r\nConnection: close\r\n\r\n${big}`);
  });
  await up.close();
  const ex = exchangesOf(trace)[0];
  assert.equal(ex?.status, 413);
  assert.equal(ex?.requestBody.text.length, big.length);
});

test('upstream unreachable: 502 to the client, recorded, no retry', async () => {
  const traceFile = join(mkdtempSync(join(tmpdir(), 'acl-proxy-')), 'trace.jsonl');
  const proxy = await startRecordingProxy({ upstream: { host: '127.0.0.1', port: 9 }, traceFile, header: header('127.0.0.1:9') });
  const got = await rawClient(proxy.port, 'GET /status HTTP/1.1\r\nHost: h\r\n\r\n');
  await proxy.close();
  assert.match(got.toString(), /^HTTP\/1.1 502/);
  const ex = exchangesOf(readFileSync(traceFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as TraceLine));
  assert.equal(ex.length, 1);
  assert.equal(ex[0]?.status, 502);
  assert.match(ex[0]?.proxyError ?? '', /ECONNREFUSED/);
});

test('trace header carries the real proxy endpoint', async () => {
  const up = await rawUpstream((req, s) => {
    if (req.includes('\r\n\r\n')) s.end(OK_EMPTY);
  });
  let endpoint = '';
  const trace = await withProxy(up.port, async (p) => {
    endpoint = `${p.host}:${p.port}`;
    await rawClient(p.port, 'GET / HTTP/1.1\r\nHost: h\r\n\r\n');
  });
  await up.close();
  assert.deepEqual((trace[0] as TraceHeader).endpoints, { proxy: endpoint, server: `127.0.0.1:${up.port}` });
});

test('BodyReader: chunk extensions and trailers', () => {
  const r = new BodyReader({ kind: 'chunked' });
  const input = Buffer.from('3;ext=1\r\nabc\r\n0\r\nX-Trailer: 1\r\n\r\nNEXT');
  const n = r.feed(input);
  assert.equal(r.done, true);
  assert.equal(input.subarray(n).toString(), 'NEXT');
  assert.equal(Buffer.concat(r.payload).toString(), 'abc');
});

test('encodeBody keeps UTF-8 text and falls back to base64 for invalid UTF-8', () => {
  assert.deepEqual(encodeBody(Buffer.from('çay')), { encoding: 'utf8', text: 'çay' });
  assert.deepEqual(encodeBody(Buffer.from([0xc3])), { encoding: 'base64', text: 'ww==' });
  assert.deepEqual(encodeBody(Buffer.alloc(0)), { encoding: 'utf8', text: '' });
});
