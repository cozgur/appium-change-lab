import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { captureEvidence, checkFailureEvidence } from '../src/evidence.ts';

const PNG_B64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString('base64');

async function fakeServer(routes: Record<string, [number, string]>): Promise<{ url: string; hits: string[]; close(): Promise<void> }> {
  const hits: string[] = [];
  const server: Server = createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    const [status, body] = routes[req.url ?? ''] ?? [404, JSON.stringify({ value: { error: 'unknown command', message: 'x' } })];
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(body);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, hits, close: () => new Promise((r) => server.close(() => r())) };
}

test('captureEvidence writes screenshot.png (decoded) and source.xml from the server', async () => {
  const srv = await fakeServer({
    '/session/S1/screenshot': [200, JSON.stringify({ value: PNG_B64 })],
    '/session/S1/source': [200, JSON.stringify({ value: '<hierarchy rotation="0"/>' })],
  });
  const dir = mkdtempSync(join(tmpdir(), 'acl-ev-'));
  const { files, errors } = await captureEvidence(srv.url, 'S1', dir);
  await srv.close();
  assert.deepEqual(errors, []);
  assert.deepEqual(files, { screenshot: 'screenshot.png', source: 'source.xml' });
  assert.deepEqual([...readFileSync(join(dir, 'screenshot.png'))], [0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  assert.equal(readFileSync(join(dir, 'source.xml'), 'utf8'), '<hierarchy rotation="0"/>');
  assert.deepEqual(srv.hits, ['GET /session/S1/screenshot', 'GET /session/S1/source']);
});

test('captureEvidence keeps what it could get and reports each failure', async () => {
  const srv = await fakeServer({
    '/session/S2/source': [200, JSON.stringify({ value: '<hierarchy/>' })],
    '/session/S2/screenshot': [500, JSON.stringify({ value: { error: 'unknown error', message: 'boom' } })],
  });
  const dir = mkdtempSync(join(tmpdir(), 'acl-ev-'));
  const { files, errors } = await captureEvidence(srv.url, 'S2', dir);
  await srv.close();
  assert.deepEqual(files, { source: 'source.xml' });
  assert.equal(errors.length, 1);
  assert.match(errors[0] ?? '', /^screenshot: GET screenshot -> HTTP 500/);
});

test('captureEvidence reports an unreachable server instead of throwing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'acl-ev-'));
  const { files, errors } = await captureEvidence('http://127.0.0.1:9', 'S3', dir);
  assert.deepEqual(files, {});
  assert.equal(errors.length, 2);
});

function writeRun(root: string, stack: string, run: string, result: object, files: Record<string, string>): void {
  const dir = join(root, 'missing-element', stack, run);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'result.json'), JSON.stringify(result));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
}

const failedRun = {
  status: 'fail',
  assertions: [{ name: 'x', pass: false }],
  files: { serverLog: 'server.log', screenshot: 'screenshot.png', source: 'source.xml' },
};
const allFiles = { 'server.log': 'log', 'screenshot.png': 'png', 'source.xml': '<x/>' };

test('checkFailureEvidence accepts assertion failures with all evidence present', () => {
  const root = mkdtempSync(join(tmpdir(), 'acl-ev-'));
  writeRun(root, 'a', 'proxy-1', failedRun, allFiles);
  writeRun(root, 'b', 'proxy-1', failedRun, allFiles);
  assert.deepEqual(checkFailureEvidence(root, 'missing-element', ['a', 'b']).map((c) => c.ok), [true, true]);
});

test('checkFailureEvidence rejects passes, errors, empty or missing evidence, and missing stacks', () => {
  const root = mkdtempSync(join(tmpdir(), 'acl-ev-'));
  writeRun(root, 'a', 'proxy-1', { ...failedRun, status: 'pass', assertions: [{ name: 'x', pass: true }] }, allFiles);
  writeRun(root, 'a', 'proxy-2', { ...failedRun, error: 'Error: session not created' }, allFiles);
  writeRun(root, 'a', 'proxy-3', failedRun, { ...allFiles, 'screenshot.png': '' });
  writeRun(root, 'a', 'proxy-4', { ...failedRun, files: { serverLog: 'server.log' } }, { 'server.log': 'log' });
  const checks = checkFailureEvidence(root, 'missing-element', ['a', 'b']);
  assert.deepEqual(checks.map((c) => [c.run, c.ok]), [
    ['missing-element/a/proxy-1', false],
    ['missing-element/a/proxy-2', false],
    ['missing-element/a/proxy-3', false],
    ['missing-element/a/proxy-4', false],
    ['missing-element/b', false],
  ]);
  assert.match(checks[0]?.problems.join() ?? '', /status is pass/);
  assert.match(checks[1]?.problems.join() ?? '', /errored/);
  assert.match(checks[2]?.problems.join() ?? '', /screenshot file screenshot.png missing or empty/);
  assert.match(checks[3]?.problems.join() ?? '', /source not referenced/);
  assert.match(checks[4]?.problems.join() ?? '', /no runs found/);
});
