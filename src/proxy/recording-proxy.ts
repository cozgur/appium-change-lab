import { createWriteStream, type WriteStream } from 'node:fs';
import { Agent, createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import type { Exchange, TraceBody, TraceHeader, TraceLine } from '../trace/types.ts';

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

/** Replaces only the Host header in a rawHeaders array; order, case and duplicates are kept. */
export function rewriteHost(rawHeaders: string[], host: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const name = rawHeaders[i] ?? '';
    out.push(name, name.toLowerCase() === 'host' ? host : (rawHeaders[i + 1] ?? ''));
  }
  return out;
}

function pickRecordedHeaders(req: IncomingMessage): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const name of RECORDED_REQUEST_HEADERS) {
    const value = req.headers[name];
    if (value !== undefined) picked[name] = Array.isArray(value) ? value.join(', ') : value;
  }
  return picked;
}

/**
 * Transparent reverse proxy between a WebDriver client and an Appium server.
 * Method, path, headers (except Host) and body bytes are forwarded unchanged, in both
 * directions, and one JSONL line is written per exchange. The proxy never sends
 * commands of its own. WebSocket upgrades are tunnelled and only marked.
 */
export async function startRecordingProxy(opts: ProxyOptions): Promise<RecordingProxy> {
  const { upstream } = opts;
  const upstreamHost = `${upstream.host}:${upstream.port}`;
  const out: WriteStream = createWriteStream(opts.traceFile);
  const write = (line: TraceLine) => out.write(`${JSON.stringify(line)}\n`);

  let seq = 0;
  const sockets = new Set<Socket>();
  // Keep-alive agent: Node only adds a Connection header when the client sent none.
  const agent = new Agent({ keepAlive: true });

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const mySeq = ++seq;
    const start = new Date();
    const startNs = process.hrtime.bigint();
    const reqChunks: Buffer[] = [];

    const upReq = httpRequest({
      host: upstream.host,
      port: upstream.port,
      method: req.method,
      path: req.url,
      headers: rewriteHost(req.rawHeaders, upstreamHost),
      agent,
    });

    req.on('data', (c: Buffer) => {
      reqChunks.push(c);
      upReq.write(c);
    });
    req.on('end', () => upReq.end());

    const finish = (status: number, resChunks: Buffer[], proxyError?: string) => {
      const exchange: Exchange = {
        type: 'exchange',
        seq: mySeq,
        method: req.method ?? '',
        path: req.url ?? '',
        requestHeaders: pickRecordedHeaders(req),
        requestBody: encodeBody(Buffer.concat(reqChunks)),
        status,
        responseBody: encodeBody(Buffer.concat(resChunks)),
        startTime: start.toISOString(),
        durationMs: Number(process.hrtime.bigint() - startNs) / 1e6,
        ...(proxyError ? { proxyError } : {}),
      };
      write(exchange);
    };

    upReq.on('response', (upRes: IncomingMessage) => {
      const resChunks: Buffer[] = [];
      res.writeHead(upRes.statusCode ?? 502, upRes.statusMessage, upRes.rawHeaders);
      upRes.on('data', (c: Buffer) => {
        resChunks.push(c);
        res.write(c);
      });
      upRes.on('end', () => {
        res.end();
        finish(upRes.statusCode ?? 0, resChunks);
      });
      upRes.on('error', (err) => {
        res.destroy(err);
        finish(upRes.statusCode ?? 0, resChunks, `upstream response error: ${err.message}`);
      });
    });

    upReq.on('error', (err) => {
      // The upstream did not answer. Tell the client and record it; never retry.
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
      res.end(`recording proxy: upstream error: ${err.message}`);
      finish(502, [], err.message);
    });
  });

  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });

  server.on('upgrade', (req: IncomingMessage, clientSocket: Socket, head: Buffer) => {
    write({ type: 'bidi-opened', seq: ++seq, path: req.url ?? '', startTime: new Date().toISOString() });
    const upSocket = connect(upstream.port, upstream.host, () => {
      const headers = rewriteHost(req.rawHeaders, upstreamHost);
      let preamble = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
      for (let i = 0; i < headers.length; i += 2) preamble += `${headers[i]}: ${headers[i + 1]}\r\n`;
      upSocket.write(`${preamble}\r\n`);
      if (head.length) upSocket.write(head);
      upSocket.pipe(clientSocket);
      clientSocket.pipe(upSocket);
    });
    sockets.add(upSocket);
    upSocket.on('close', () => sockets.delete(upSocket));
    upSocket.on('error', () => clientSocket.destroy());
    clientSocket.on('error', () => upSocket.destroy());
  });

  const listenHost = opts.listenHost ?? '127.0.0.1';
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, listenHost, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  write({ ...opts.header, endpoints: { proxy: `${listenHost}:${port}`, server: opts.header.endpoints.server } });

  return {
    host: listenHost,
    port,
    close: async () => {
      for (const s of sockets) s.destroy();
      agent.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await new Promise<void>((resolve) => out.end(resolve));
    },
  };
}
