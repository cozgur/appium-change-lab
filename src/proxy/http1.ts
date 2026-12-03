/**
 * Minimal passive HTTP/1.1 parsing for the recording proxy: it finds message boundaries
 * and decodes bodies for the record, while the proxy forwards the original bytes.
 */

export interface Head {
  /** Bytes of the head including the final CRLFCRLF. */
  length: number;
  startLine: string;
  /** Raw header lines in order: [name, value] as sent (value trimmed of OWS). */
  headers: [string, string][];
  /** The head text split into lines (latin1), for byte-exact re-assembly. */
  lines: string[];
}

const CRLFCRLF = Buffer.from('\r\n\r\n');

export function parseHead(buf: Buffer): Head | undefined {
  const idx = buf.indexOf(CRLFCRLF);
  if (idx < 0) return undefined;
  const text = buf.subarray(0, idx).toString('latin1');
  const lines = text.split('\r\n');
  const headers: [string, string][] = [];
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(':');
    if (colon > 0) headers.push([line.slice(0, colon), line.slice(colon + 1).trim()]);
  }
  return { length: idx + 4, startLine: lines[0] ?? '', headers, lines };
}

export function headerValues(head: Head, name: string): string[] {
  const lower = name.toLowerCase();
  return head.headers.filter(([n]) => n.toLowerCase() === lower).map(([, v]) => v);
}

/** Rebuilds the head bytes with only the Host header's value replaced. */
export function rewriteHostHead(head: Head, host: string): Buffer {
  const lines = head.lines.map((line, i) => {
    if (i === 0) return line;
    const colon = line.indexOf(':');
    if (colon <= 0 || line.slice(0, colon).toLowerCase() !== 'host') return line;
    const ows = /^[ \t]*/.exec(line.slice(colon + 1))?.[0] ?? '';
    return `${line.slice(0, colon + 1)}${ows}${host}`;
  });
  return Buffer.from(`${lines.join('\r\n')}\r\n\r\n`, 'latin1');
}

export type Framing = { kind: 'none' } | { kind: 'length'; length: number } | { kind: 'chunked' } | { kind: 'close' };

export function requestFraming(head: Head): Framing {
  if (headerValues(head, 'transfer-encoding').some((v) => /(^|,)\s*chunked\s*$/i.test(v))) return { kind: 'chunked' };
  const cl = headerValues(head, 'content-length')[0];
  if (cl !== undefined && /^\d+$/.test(cl)) return { kind: 'length', length: Number(cl) };
  return { kind: 'none' };
}

export function responseFraming(head: Head, requestMethod: string, status: number): Framing {
  if (requestMethod === 'HEAD' || (status >= 100 && status < 200) || status === 204 || status === 304) return { kind: 'none' };
  if (headerValues(head, 'transfer-encoding').some((v) => /(^|,)\s*chunked\s*$/i.test(v))) return { kind: 'chunked' };
  const cl = headerValues(head, 'content-length')[0];
  if (cl !== undefined && /^\d+$/.test(cl)) return { kind: 'length', length: Number(cl) };
  return { kind: 'close' };
}

/**
 * Incremental body reader. feed() returns how many bytes of the input belong to this
 * body (to forward unchanged) and whether the body is complete; decoded payload bytes
 * are collected in `payload`.
 */
export class BodyReader {
  payload: Buffer[] = [];
  done = false;
  private remaining = 0;
  private state: 'size' | 'data' | 'data-crlf' | 'trailer' = 'size';
  private line = '';
  private readonly framing: Framing;

  constructor(framing: Framing) {
    this.framing = framing;
    if (framing.kind === 'none') this.done = true;
    if (framing.kind === 'length') {
      this.remaining = framing.length;
      if (this.remaining === 0) this.done = true;
    }
  }

  feed(buf: Buffer): number {
    if (this.done) return 0;
    const f = this.framing;
    if (f.kind === 'close') {
      this.payload.push(buf);
      return buf.length;
    }
    if (f.kind === 'length') {
      const n = Math.min(this.remaining, buf.length);
      this.payload.push(buf.subarray(0, n));
      this.remaining -= n;
      if (this.remaining === 0) this.done = true;
      return n;
    }
    // chunked
    let i = 0;
    while (i < buf.length && !this.done) {
      if (this.state === 'data') {
        const n = Math.min(this.remaining, buf.length - i);
        this.payload.push(buf.subarray(i, i + n));
        this.remaining -= n;
        i += n;
        if (this.remaining === 0) this.state = 'data-crlf';
        continue;
      }
      // Line-oriented states: size line, CRLF after data, trailer lines.
      const ch = String.fromCharCode(buf[i] as number);
      i++;
      this.line += ch;
      if (!this.line.endsWith('\r\n')) continue;
      const line = this.line.slice(0, -2);
      this.line = '';
      if (this.state === 'size') {
        const size = Number.parseInt(line.split(';')[0]?.trim() ?? '', 16);
        if (Number.isNaN(size)) throw new Error(`bad chunk size line: ${JSON.stringify(line)}`);
        if (size === 0) this.state = 'trailer';
        else {
          this.remaining = size;
          this.state = 'data';
        }
      } else if (this.state === 'data-crlf') {
        this.state = 'size';
      } else if (line === '') {
        this.done = true;
      }
    }
    return i;
  }

  /** For close-delimited bodies: the connection ended, so the body is complete. */
  end(): void {
    if (this.framing.kind === 'close') this.done = true;
  }
}
