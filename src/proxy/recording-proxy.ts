import { closeSync, openSync, writeSync } from 'node:fs';
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import type { BidiOpened, Exchange, TraceBody, TraceHeader, TraceLine } from '../trace/types.ts';
import { BodyReader, headerValues, parseHead, requestFraming, responseFraming, rewriteHostHead, type Head } from './http1.ts';

/** Request headers recorded per exchange. Everything is forwarded; only these are stored. */
const RECORDED_REQUEST_HEADERS = ['content-type', 'origin'] as const;

export interface ProxyOptions {
  upstream: { host: string; port: number };
  traceFile: string;
  /** Written as the first line once the proxy listens; endpoints.proxy is filled in then. */
  header: Omit<TraceHeader, 'endpoints'> & { endpoints: { server: string } };
  listenHost?: string;
}

export interface RecordingProxy {
  host: string;
  port: number;
  close(): Promise<void>;
}

/** Stores a body as UTF-8 text when it round-trips, otherwise as base64. Raw bytes are never lost. */
export function encodeBody(buf: Buffer): TraceBody {
  if (buf.length === 0) return { encoding: 'utf8', text: '' };
  const text = buf.toString('utf8');
  if (Buffer.from(text, 'utf8').equals(buf)) return { encoding: 'utf8', text };
  return { encoding: 'base64', text: buf.toString('base64') };
}

function recordedHeaders(head: Head): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const name of RECORDED_REQUEST_HEADERS) {
    const values = headerValues(head, name);
    if (values.length) out[name] = values;
  }
  return out;
}

interface Pending {
  seq: number;
  method: string;
  path: string;
  isUpgrade: boolean;
  requestHeaders: Record<string, string[]>;
  requestBody: BodyReader;
  start: Date;
  startNs: bigint;
  status: number;
  responseBody?: BodyReader;
  responseDone: boolean;
  recorded: boolean;
  /** The connection's set of unrecorded exchanges; the exchange removes itself when recorded. */
  open: Set<Pending>;
}

/**
 * Transparent byte-level reverse proxy between a WebDriver client and an Appium server.
 *
 * The client's bytes are forwarded unchanged except for the value of the Host header,
 * and the server's bytes are forwarded unchanged. Nothing is added: no Connection,
 * Transfer-Encoding, Date or Origin header. Both directions are parsed passively
 * to write one JSONL line per exchange. Accepted WebSocket upgrades (101) are tunnelled
 * and marked `bidi-opened`. The proxy never sends commands of its own; it answers
 * only when the upstream cannot be reached (502).
 */
export async function startRecordingProxy(opts: ProxyOptions): Promise<RecordingProxy> {
  const { upstream } = opts;
  const upstreamHost = `${upstream.host}:${upstream.port}`;
  const listenHost = opts.listenHost ?? '127.0.0.1';
  const fd = openSync(opts.traceFile, 'w');
  let closed = false;
  // Synchronous writes: a line is on disk as soon as the exchange ends, and nothing is lost at close.
  const write = (line: TraceLine) => {
    if (!closed) writeSync(fd, `${JSON.stringify(line)}\n`);
  };

  let seq = 0;
  const sockets = new Set<Socket>();
  const connections = new Set<{ pending: Pending[]; open: Set<Pending> }>();

  const finish = (p: Pending, proxyError?: string) => {
    if (p.recorded) return;
    p.recorded = true;
    p.open.delete(p);
    const exchange: Exchange = {
      type: 'exchange',
      seq: p.seq,
      method: p.method,
      path: p.path,
      requestHeaders: p.requestHeaders,
      requestBody: encodeBody(Buffer.concat(p.requestBody.payload)),
      status: p.status,
      responseBody: encodeBody(Buffer.concat(p.responseBody?.payload ?? [])),
      startTime: p.start.toISOString(),
      durationMs: Number(process.hrtime.bigint() - p.startNs) / 1e6,
      ...(proxyError ? { proxyError } : {}),
    };
    write(exchange);
  };

  const server: Server = createServer((client: Socket) => {
    sockets.add(client);
    const conn = { pending: [] as Pending[], open: new Set<Pending>() };
    connections.add(conn);
    const up = connect(upstream.port, upstream.host);
    sockets.add(up);

    let reqBuf = Buffer.alloc(0);
    let current: Pending | undefined; // request whose body is still arriving
    let resBuf = Buffer.alloc(0);
    let responding: Pending | undefined; // response whose body is still arriving
    let tunnel = false;
    let upConnected = false;
    let anyResponseBytes = false;

    const completeResponse = (p: Pending) => {
      p.responseDone = true;
      conn.pending.shift();
      if (p.requestBody.done) finish(p);
    };

    const pumpRequest = () => {
      while (!tunnel && reqBuf.length) {
        if (!current) {
          const head = parseHead(reqBuf);
          if (!head) return;
          const [method = '', path = ''] = head.startLine.split(' ');
          const isUpgrade = headerValues(head, 'upgrade').length > 0 &&
            headerValues(head, 'connection').some((v) => /(^|,)\s*upgrade\s*(,|$)/i.test(v));
          current = {
            seq: ++seq,
            method,
            path,
            isUpgrade,
            requestHeaders: recordedHeaders(head),
            requestBody: new BodyReader(isUpgrade ? { kind: 'none' } : requestFraming(head)),
            start: new Date(),
            startNs: process.hrtime.bigint(),
            status: 0,
            responseDone: false,
            recorded: false,
            open: conn.open,
          };
          conn.pending.push(current);
          conn.open.add(current);
          up.write(rewriteHostHead(head, upstreamHost));
          reqBuf = reqBuf.subarray(head.length);
        }
        const n = current.requestBody.feed(reqBuf);
        if (n > 0) up.write(reqBuf.subarray(0, n));
        reqBuf = reqBuf.subarray(n);
        if (!current.requestBody.done) return;
        // Recorded only when both directions are complete, so an early response never truncates the request body.
        if (current.responseDone) finish(current);
        current = undefined;
      }
      if (tunnel && reqBuf.length) {
        up.write(reqBuf);
        reqBuf = Buffer.alloc(0);
      }
    };

    const pumpResponse = () => {
      while (!tunnel && resBuf.length) {
        if (!responding) {
          const head = parseHead(resBuf);
          if (!head) return;
          const p = conn.pending[0];
          client.write(resBuf.subarray(0, head.length));
          resBuf = resBuf.subarray(head.length);
          if (!p) continue; // unsolicited response; forwarded, nothing to record
          const status = Number(head.startLine.split(' ')[1] ?? 0);
          if (status === 101 && p.isUpgrade) {
            const marker: BidiOpened = {
              type: 'bidi-opened',
              seq: p.seq,
              path: p.path,
              status,
              requestHeaders: p.requestHeaders,
              startTime: p.start.toISOString(),
            };
            p.recorded = true;
            p.open.delete(p);
            write(marker);
            conn.pending.shift();
            tunnel = true;
            break;
          }
          if (status >= 100 && status < 200) continue; // interim response; the final one follows
          p.status = status;
          p.responseBody = new BodyReader(responseFraming(head, p.method, status));
          responding = p;
        }
        const n = responding.responseBody!.feed(resBuf);
        if (n > 0) client.write(resBuf.subarray(0, n));
        resBuf = resBuf.subarray(n);
        if (!responding.responseBody!.done) return;
        completeResponse(responding);
        responding = undefined;
      }
      if (tunnel) {
        if (resBuf.length) client.write(resBuf);
        resBuf = Buffer.alloc(0);
        pumpRequest();
      }
    };

    client.on('data', (d: Buffer) => {
      if (tunnel) {
        up.write(d);
        return;
      }
      reqBuf = Buffer.concat([reqBuf, d]);
      try {
        pumpRequest();
      } catch (err) {
        for (const p of conn.pending) finish(p, `unparseable request: ${(err as Error).message}`);
        client.destroy();
        up.destroy();
      }
    });
    up.on('connect', () => {
      upConnected = true;
    });
    up.on('data', (d: Buffer) => {
      anyResponseBytes = true;
      if (tunnel) {
        client.write(d);
        return;
      }
      resBuf = Buffer.concat([resBuf, d]);
      try {
        pumpResponse();
      } catch (err) {
        for (const p of conn.pending) finish(p, `unparseable response: ${(err as Error).message}`);
        client.destroy();
        up.destroy();
      }
    });
    up.on('end', () => {
      if (responding?.responseBody) {
        responding.responseBody.end();
        if (responding.responseBody.done) {
          completeResponse(responding);
          responding = undefined;
        }
      }
      client.end();
    });
    up.on('error', (err) => {
      if (!upConnected && !anyResponseBytes) {
        // Upstream unreachable: the only case where the proxy speaks, so the client is not left hanging.
        const body = `recording proxy: upstream error: ${err.message}`;
        for (const p of conn.pending) {
          p.status = 502;
          p.responseBody = new BodyReader({ kind: 'close' });
          p.responseBody.feed(Buffer.from(body));
          finish(p, err.message);
        }
        if (!client.destroyed) {
          client.end(`HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
        }
        return;
      }
      for (const p of conn.pending) finish(p, `upstream error: ${err.message}`);
      client.destroy();
    });
    const onClose = (who: string) => () => {
      for (const p of [...conn.open]) finish(p, `${who} closed the connection before the exchange completed`);
      connections.delete(conn);
    };
    client.on('close', () => {
      onClose('client')();
      up.destroy();
      sockets.delete(client);
    });
    up.on('close', () => {
      onClose('upstream')();
      sockets.delete(up);
    });
    client.on('error', () => up.destroy());
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, listenHost, () => resolve());
    });
  } catch (err) {
    closeSync(fd);
    throw err;
  }
  const { port } = server.address() as AddressInfo;
  write({ ...opts.header, endpoints: { proxy: `${listenHost}:${port}`, server: opts.header.endpoints.server } });

  return {
    host: listenHost,
    port,
    close: async () => {
      // Record anything still in flight before tearing down, so no exchange disappears.
      for (const conn of connections) {
        for (const p of [...conn.open]) finish(p, 'incomplete when the proxy was closed');
      }
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const s of sockets) s.destroy();
      });
      closed = true;
      closeSync(fd);
    },
  };
}
