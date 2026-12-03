import type { Exchange, TraceBody, TraceHeader, TraceLine } from '../trace/types.ts';

/**
 * Raw trace -> normalized trace. Each rule is documented in docs/normalization.md with
 * the same id. Rules only remove values that differ between two runs of the same cell.
 * They never hide a difference between stacks. Cross-stack ignore rules belong to CP2.
 */

export const W3C_ELEMENT_KEY = 'element-6066-11e4-a52e-4f735466cecf';
const LEGACY_ELEMENT_KEY = 'ELEMENT';

export type NormalizedBody = { json: unknown } | { text: string } | { base64: string };

export interface NormalizedExchange {
  type: 'exchange';
  seq: number;
  method: string;
  path: string;
  requestHeaders: Record<string, string>;
  request: NormalizedBody;
  status: number;
  response: NormalizedBody;
  proxyError?: string;
}

export interface NormalizedBidiOpened {
  type: 'bidi-opened';
  seq: number;
  path: string;
}

export type NormalizedLine = TraceHeader | NormalizedExchange | NormalizedBidiOpened;

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

function parseBody(body: TraceBody): { json: Json } | { text: string } | { base64: string } {
  if (body.encoding === 'base64') return { base64: body.text };
  if (body.text === '') return { text: '' };
  try {
    return { json: JSON.parse(body.text) as Json };
  } catch {
    return { text: body.text };
  }
}

function isObject(v: Json | undefined): v is { [k: string]: Json } {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Pass 1: collect volatile ids in trace order, so placeholders follow first-seen order. */
function collectIds(exchanges: Exchange[]): { sessions: string[]; elements: string[] } {
  const sessions: string[] = [];
  const elements: string[] = [];
  const addElement = (id: string) => {
    if (!elements.includes(id)) elements.push(id);
  };
  const walk = (v: Json) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!isObject(v)) return;
    for (const key of [W3C_ELEMENT_KEY, LEGACY_ELEMENT_KEY]) {
      const id = v[key];
      if (typeof id === 'string') addElement(id);
    }
    Object.values(v).forEach(walk);
  };
  for (const ex of exchanges) {
    const res = parseBody(ex.responseBody);
    if (!('json' in res)) continue;
    // N1: the session id comes from the New Session response (W3C value.sessionId, or legacy top level).
    if (ex.method === 'POST' && /^\/session\/?$/.test(ex.path.split('?')[0] ?? '')) {
      const body = res.json;
      const id = isObject(body) ? (isObject(body.value) ? body.value.sessionId : undefined) ?? body.sessionId : undefined;
      if (typeof id === 'string' && !sessions.includes(id)) sessions.push(id);
    }
    // N2: element references in any response.
    walk(res.json);
  }
  return { sessions, elements };
}

interface Replacement {
  from: string;
  to: string;
}

function replaceAll(s: string, replacements: Replacement[]): string {
  let out = s;
  for (const r of replacements) {
    if (r.from !== '') out = out.split(r.from).join(r.to);
  }
  return out;
}

function mapStrings(v: Json, f: (s: string) => string): Json {
  if (typeof v === 'string') return f(v);
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, f));
  if (isObject(v)) {
    const out: { [k: string]: Json } = {};
    for (const [k, x] of Object.entries(v)) out[k] = mapStrings(x, f);
    return out;
  }
  return v;
}

const SCREENSHOT_PATH = /^\/session\/[^/]+\/(element\/[^/]+\/)?screenshot$/;
const SOURCE_PATH = /^\/session\/[^/]+\/source$/;

/** N5, N6, N7: payloads replaced by fixed placeholders. Error and message stay. */
function maskPayloads(ex: Exchange, response: Json): Json {
  if (!isObject(response)) return response;
  const path = ex.path.split('?')[0] ?? '';
  const out = { ...response };
  if (ex.method === 'GET' && ex.status === 200 && typeof out.value === 'string') {
    if (SCREENSHOT_PATH.test(path)) out.value = '<screenshot>';
    else if (SOURCE_PATH.test(path)) out.value = '<source>';
  }
  if (isObject(out.value) && typeof out.value.stacktrace === 'string') {
    out.value = { ...out.value, stacktrace: '<stacktrace>' };
  }
  return out;
}

function normalizeBody(parsed: ReturnType<typeof parseBody>, replacements: Replacement[]): NormalizedBody {
  if ('json' in parsed) return { json: mapStrings(parsed.json, (s) => replaceAll(s, replacements)) };
  if ('text' in parsed) return { text: replaceAll(parsed.text, replacements) };
  return parsed;
}

export function normalizeTrace(lines: TraceLine[]): NormalizedLine[] {
  const header = lines.find((l): l is TraceHeader => l.type === 'header');
  if (!header) throw new Error('Trace has no header line.');
  const exchanges = lines.filter((l): l is Exchange => l.type === 'exchange').sort((a, b) => a.seq - b.seq);
  const { sessions, elements } = collectIds(exchanges);

  const replacements: Replacement[] = [
    ...sessions.map((from) => ({ from, to: '<session>' })), // N1
    ...elements.map((from, i) => ({ from, to: `<el:${i + 1}>` })), // N2
    { from: header.endpoints.proxy, to: '<proxy>' }, // N3
    { from: header.endpoints.server, to: '<server>' }, // N3
  ];

  const out: NormalizedLine[] = [
    { ...header, endpoints: { proxy: '<proxy>', server: '<server>' } },
  ];
  const body = lines
    .filter((l) => l.type !== 'header')
    .sort((a, b) => (a as { seq: number }).seq - (b as { seq: number }).seq);
  for (const line of body) {
    if (line.type === 'bidi-opened') {
      // N4: startTime dropped.
      out.push({ type: 'bidi-opened', seq: line.seq, path: replaceAll(line.path, replacements) });
      continue;
    }
    if (line.type !== 'exchange') continue;
    const response = parseBody(line.responseBody);
    const masked = 'json' in response ? { json: maskPayloads(line, response.json) } : response;
    // N4: startTime and durationMs are not copied.
    out.push({
      type: 'exchange',
      seq: line.seq,
      method: line.method,
      path: replaceAll(line.path, replacements),
      requestHeaders: line.requestHeaders,
      request: normalizeBody(parseBody(line.requestBody), replacements),
      status: line.status,
      response: normalizeBody(masked, replacements),
      ...(line.proxyError ? { proxyError: replaceAll(line.proxyError, replacements) } : {}),
    });
  }
  return out;
}

export function parseTrace(jsonl: string): TraceLine[] {
  return jsonl
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as TraceLine);
}

export function serializeNormalized(lines: NormalizedLine[]): string {
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}
