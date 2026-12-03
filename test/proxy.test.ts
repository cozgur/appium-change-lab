import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { encodeBody, rewriteHost, startRecordingProxy, type RecordingProxy } from '../src/proxy/recording-proxy.ts';
import type { Exchange, TraceHeader, TraceLine } from '../src/trace/types.ts';

interface Seen {
  method: string;
  url: string;
  rawHeaders: string[];
  body: Buffer;
}

const seen: Seen[] = [];
let upstream: Server;
let upstreamPort = 0;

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

before(async () => {
  upstream = createServer((req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', rawHeaders: req.rawHeaders, body: Buffer.concat(chunks) });
      if (req.url === '/binary') {
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        res.end(Buffer.from([0xff, 0xfe, 0x00, 0x01]));
        return;
      }
      res.writeHead(req.url === '/bad' ? 400 : 200, { 'content-type': 'application/json', 'x-upstream': 'yes' });
      res.end(JSON.stringify({ value: { echoed: Buffer.concat(chunks).toString('utf8') } }));
    });
  });
  upstream.on('upgrade', (_req, socket) => {
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.on('data', (d: Buffer) => socket.write(d)); // echo
  });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
  upstreamPort = (upstream.address() as AddressInfo).port;
});

after(async () => {
  upstream.closeAllConnections();
  await new Promise<void>((r) => upstream.close(() => r()));
});

async function withProxy(fn: (p: RecordingProxy) => Promise<void>): Promise<TraceLine[]> {
  const dir = mkdtempSync(join(tmpdir(), 'acl-proxy-'));
  const traceFile = join(dir, 'trace.jsonl');
  const proxy = await startRecordingProxy({
    upstream: { host: '127.0.0.1', port: upstreamPort },
    traceFile,
    header: header(`127.0.0.1:${upstreamPort}`),
  });
  try {
    await fn(proxy);
  } finally {
    await proxy.close();
  }
  return readFileSync(traceFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as TraceLine);
}

/**
 * Sends an exact HTTP/1.1 request over a raw socket so nothing adds or reorders headers.
 * Requests use "Connection: close", so the response ends when the socket ends.
 */
function rawRequest(port: number, request: string | Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const s = connect(port, '127.0.0.1', () => s.write(request));
    const chunks: Buffer[] = [];
    s.on('data', (c: Buffer) => chunks.push(c));
    s.on('end', () => resolve(Buffer.concat(chunks).toString('latin1')));
    s.on('error', reject);
  });
}

function headerPairs(raw: string[]): [string, string][] {
  const pairs: [string, string][] = [];
  for (let i = 0; i < raw.length; i += 2) pairs.push([raw[i] ?? '', raw[i + 1] ?? '']);
  return pairs;
}

test('malformed JSON body is forwarded byte-for-byte and recorded raw', async () => {
  seen.length = 0;
  const body = '{"implicit": 5000';
  const trace = await withProxy(async (p) => {
    await rawRequest(p.port,
      `POST /bad HTTP/1.1\r\nHost: 127.0.0.1:${p.port}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
  });
  assert.equal(seen[0]?.body.toString('utf8'), body);
  const ex = trace.find((l): l is Exchange => l.type === 'exchange');
  assert.deepEqual(ex?.requestBody, { encoding: 'utf8', text: body });
  assert.equal(ex?.status, 400);
  assert.equal(ex?.requestHeaders['content-type'], 'application/json');
});

test('non-JSON and empty-array bodies pass through unchanged', async () => {
  seen.length = 0;
  await withProxy(async (p) => {
    for (const body of ['hello world', '[]']) {
      await rawRequest(p.port,
        `POST /x HTTP/1.1\r\nHost: h\r\nContent-Type: text/plain\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
    }
  });
  assert.deepEqual(seen.map((s) => s.body.toString('utf8')), ['hello world', '[]']);
});

test('Origin header is forwarded when present and recorded', async () => {
  seen.length = 0;
  const trace = await withProxy(async (p) => {
    await rawRequest(p.port,
      'POST /x HTTP/1.1\r\nHost: h\r\nOrigin: http://evil.example\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}');
  });
  assert.deepEqual(headerPairs(seen[0]?.rawHeaders ?? []).filter(([k]) => k.toLowerCase() === 'origin'), [['Origin', 'http://evil.example']]);
  const ex = trace.find((l): l is Exchange => l.type === 'exchange');
  assert.equal(ex?.requestHeaders.origin, 'http://evil.example');
});

test('the proxy never adds an Origin header', async () => {
  seen.length = 0;
  await withProxy(async (p) => {
    await rawRequest(p.port, 'POST /x HTTP/1.1\r\nHost: h\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}');
  });
  assert.equal(headerPairs(seen[0]?.rawHeaders ?? []).some(([k]) => k.toLowerCase() === 'origin'), false);
});

test('headers other than Host keep their names, case, order and values', async () => {
  seen.length = 0;
  await withProxy(async (p) => {
    await rawRequest(p.port,
      'GET /status HTTP/1.1\r\nHost: client-side:1\r\nX-B: 2\r\nx-a: 1\r\nUser-Agent: wdio/10\r\nConnection: close\r\n\r\n');
  });
  assert.deepEqual(headerPairs(seen[0]?.rawHeaders ?? []), [
    ['Host', `127.0.0.1:${upstreamPort}`],
    ['X-B', '2'],
    ['x-a', '1'],
    ['User-Agent', 'wdio/10'],
    ['Connection', 'close'],
  ]);
  assert.equal(seen[0]?.method, 'GET');
  assert.equal(seen[0]?.url, '/status');
});

test('response status, headers and binary body reach the client unchanged', async () => {
  const trace = await withProxy(async (p) => {
    const res = await fetch(`http://127.0.0.1:${p.port}/binary`);
    assert.equal(res.status, 200);
    assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [0xff, 0xfe, 0x00, 0x01]);
    const res2 = await fetch(`http://127.0.0.1:${p.port}/json`, { method: 'POST', body: '{"a":1}' });
    assert.equal(res2.headers.get('x-upstream'), 'yes');
    assert.deepEqual(await res2.json(), { value: { echoed: '{"a":1}' } });
  });
  const exchanges = trace.filter((l): l is Exchange => l.type === 'exchange');
  assert.deepEqual(exchanges[0]?.responseBody, { encoding: 'base64', text: '//4AAQ==' });
  assert.deepEqual(exchanges.map((e) => e.seq), [1, 2]);
});

test('trace starts with the header, including the real proxy endpoint, and records timing', async () => {
  let proxyEndpoint = '';
  const trace = await withProxy(async (p) => {
    proxyEndpoint = `${p.host}:${p.port}`;
    await fetch(`http://127.0.0.1:${p.port}/json`);
  });
  assert.equal(trace[0]?.type, 'header');
  assert.deepEqual((trace[0] as TraceHeader).endpoints, { proxy: proxyEndpoint, server: `127.0.0.1:${upstreamPort}` });
  const ex = trace[1] as Exchange;
  assert.equal(typeof ex.durationMs, 'number');
  assert.ok(!Number.isNaN(Date.parse(ex.startTime)));
});

test('WebSocket upgrades are tunnelled and marked as bidi-opened', async () => {
  const trace = await withProxy(async (p) => {
    const reply = await new Promise<string>((resolve, reject) => {
      const s = connect(p.port, '127.0.0.1', () => {
        s.write('GET /bidi/abc HTTP/1.1\r\nHost: h\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
      });
      let buf = '';
      s.on('data', (d: Buffer) => {
        buf += d.toString('latin1');
        if (buf.includes('\r\n\r\n') && !buf.includes('ping')) s.write('ping');
        if (buf.endsWith('ping')) {
          s.destroy();
          resolve(buf);
        }
      });
      s.on('error', reject);
    });
    assert.match(reply, /^HTTP\/1.1 101/);
  });
  assert.deepEqual(
    trace.filter((l) => l.type === 'bidi-opened').map((l) => ({ ...l, startTime: 'x' })),
    [{ type: 'bidi-opened', seq: 1, path: '/bidi/abc', startTime: 'x' }],
  );
});

test('upstream failure returns 502 to the client and is recorded, without retry', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'acl-proxy-'));
  const traceFile = join(dir, 'trace.jsonl');
  // Port 9 (discard) on localhost is closed on CI runners and dev machines.
  const proxy = await startRecordingProxy({ upstream: { host: '127.0.0.1', port: 9 }, traceFile, header: header('127.0.0.1:9') });
  const res = await fetch(`http://127.0.0.1:${proxy.port}/status`);
  assert.equal(res.status, 502);
  await res.text();
  await proxy.close();
  const lines = readFileSync(traceFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as TraceLine);
  const ex = lines.filter((l): l is Exchange => l.type === 'exchange');
  assert.equal(ex.length, 1);
  assert.equal(ex[0]?.status, 502);
  assert.match(ex[0]?.proxyError ?? '', /ECONNREFUSED/);
});

test('encodeBody keeps UTF-8 text and falls back to base64 for invalid UTF-8', () => {
  assert.deepEqual(encodeBody(Buffer.from('çay')), { encoding: 'utf8', text: 'çay' });
  assert.deepEqual(encodeBody(Buffer.from([0xc3])), { encoding: 'base64', text: 'ww==' });
  assert.deepEqual(encodeBody(Buffer.alloc(0)), { encoding: 'utf8', text: '' });
});

test('rewriteHost only touches Host', () => {
  assert.deepEqual(rewriteHost(['host', 'a', 'X-Host', 'b', 'HOST', 'c'], 'new'), ['host', 'new', 'X-Host', 'b', 'HOST', 'new']);
});
