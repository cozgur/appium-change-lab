import { applyEdits, getKey, tryParseRawJson, walk, type Edit, type JsonNode } from '../json/raw-json.ts';
import type { Exchange, TraceBody, TraceHeader, TraceLine } from '../trace/types.ts';

/**
 * Raw trace -> normalized trace. Rules N1-N7 are documented in docs/normalization.md.
 *
 * Bodies are never parsed and re-serialized. JSON bodies are parsed losslessly only to
 * locate tokens, and the original text is edited at those spans. Number literals,
 * escapes, whitespace, key order and duplicate keys therefore survive unchanged, and a
 * formatting difference between stacks stays visible.
 */

export const W3C_ELEMENT_KEY = 'element-6066-11e4-a52e-4f735466cecf';
const LEGACY_ELEMENT_KEY = 'ELEMENT';
const ELEMENT_KEYS = new Set([W3C_ELEMENT_KEY, LEGACY_ELEMENT_KEY]);
/** Element ids shorter than this are replaced only where they are known to be element ids. */
const MIN_EMBEDDED_ID_LENGTH = 8;

export interface NormalizedBody {
  encoding: 'utf8' | 'base64';
  text: string;
  /** Whether text is a valid JSON document. */
  json: boolean;
}

export interface NormalizedExchange {
  type: 'exchange';
  seq: number;
  method: string;
  path: string;
  requestHeaders: Record<string, string[]>;
  request: NormalizedBody;
  status: number;
  response: NormalizedBody;
  proxyError?: string;
}

export interface NormalizedBidiOpened {
  type: 'bidi-opened';
  seq: number;
  path: string;
  status: number;
  requestHeaders: Record<string, string[]>;
}

export type NormalizedLine = TraceHeader | NormalizedExchange | NormalizedBidiOpened;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface Context {
  sessions: string[];
  elements: string[];
  endpoints: { value: string; placeholder: string }[];
}

/** Replaces ids and endpoints inside free text, only at token boundaries. */
function replaceInText(s: string, ctx: Context): string {
  let out = s;
  for (const id of ctx.sessions) {
    out = out.replace(new RegExp(`(?<![A-Za-z0-9_-])${escapeRe(id)}(?![A-Za-z0-9_-])`, 'g'), '<session>');
  }
  ctx.elements.forEach((id, i) => {
    if (id.length >= MIN_EMBEDDED_ID_LENGTH) {
      out = out.replace(new RegExp(`(?<![A-Za-z0-9_-])${escapeRe(id)}(?![A-Za-z0-9_-])`, 'g'), `<el:${i + 1}>`);
    }
  });
  for (const e of ctx.endpoints) {
    if (e.value) out = out.replace(new RegExp(`(?<![A-Za-z0-9.])${escapeRe(e.value)}(?!\\d)`, 'g'), e.placeholder);
  }
  return out;
}

/** N1, N2 in paths: whole path segments only. */
function normalizePath(path: string, ctx: Context): string {
  const q = path.indexOf('?');
  const p = q >= 0 ? path.slice(0, q) : path;
  const segs = p.split('/').map((seg) => {
    if (ctx.sessions.includes(seg)) return '<session>';
    const el = ctx.elements.indexOf(seg);
    return el >= 0 ? `<el:${el + 1}>` : seg;
  });
  return segs.join('/') + (q >= 0 ? `?${replaceInText(path.slice(q + 1), ctx)}` : '');
}

const SCREENSHOT_PATH = /^\/session\/[^/]+\/(element\/[^/]+\/)?screenshot$/;
const SOURCE_PATH = /^\/session\/[^/]+\/source$/;

interface Masks {
  /** N5/N6: the response `value` node to replace, with its placeholder. */
  payload?: { node: JsonNode; placeholder: string };
}

function normalizeBody(body: TraceBody, ctx: Context, masks: Masks = {}): NormalizedBody {
  if (body.encoding === 'base64') return { encoding: 'base64', text: body.text, json: false };
  const root = body.text === '' ? undefined : tryParseRawJson(body.text);
  if (!root) return { encoding: 'utf8', text: replaceInText(body.text, ctx), json: false };

  const edits: Edit[] = [];
  const masked = new Set<JsonNode>();
  if (masks.payload) {
    edits.push({ start: masks.payload.node.start, end: masks.payload.node.end, text: JSON.stringify(masks.payload.placeholder) });
    masked.add(masks.payload.node);
  }
  // N7: value.stacktrace.
  const stack = getKey(getKey(root, 'value'), 'stacktrace');
  if (stack?.t === 'str') {
    edits.push({ start: stack.start, end: stack.end, text: '"<stacktrace>"' });
    masked.add(stack);
  }
  walk(root, (node, parentKey) => {
    if (node.t !== 'str' || masked.has(node)) return;
    const raw = body.text.slice(node.start, node.end);
    // N2: known element-reference positions are replaced whatever the id length.
    const el = parentKey !== undefined && ELEMENT_KEYS.has(parentKey) ? ctx.elements.indexOf(node.value) : -1;
    if (el >= 0) {
      edits.push({ start: node.start, end: node.end, text: `"<el:${el + 1}>"` });
      return;
    }
    const replaced = replaceInText(raw, ctx);
    if (replaced !== raw) edits.push({ start: node.start, end: node.end, text: replaced });
  });
  return { encoding: 'utf8', text: applyEdits(body.text, edits), json: true };
}

function normalizeHeaders(h: Record<string, string[]>, ctx: Context): Record<string, string[]> {
  return Object.fromEntries(Object.entries(h).map(([k, vs]) => [k, vs.map((v) => replaceInText(v, ctx))]));
}

/** Pass 1: collect volatile ids in trace order, so placeholders follow first-seen order. */
function collectIds(exchanges: Exchange[]): { sessions: string[]; elements: string[] } {
  const sessions: string[] = [];
  const elements: string[] = [];
  for (const ex of exchanges) {
    if (ex.responseBody.encoding !== 'utf8') continue;
    const root = tryParseRawJson(ex.responseBody.text);
    if (!root) continue;
    if (ex.method === 'POST' && /^\/session\/?$/.test(ex.path.split('?')[0] ?? '')) {
      const id = getKey(getKey(root, 'value'), 'sessionId') ?? getKey(root, 'sessionId');
      if (id?.t === 'str' && !sessions.includes(id.value)) sessions.push(id.value);
    }
    walk(root, (node, parentKey) => {
      if (node.t === 'str' && parentKey !== undefined && ELEMENT_KEYS.has(parentKey) && !elements.includes(node.value)) {
        elements.push(node.value);
      }
    });
  }
  return { sessions, elements };
}

function payloadMask(ex: Exchange): Masks {
  if (ex.method !== 'GET' || ex.status !== 200 || ex.responseBody.encoding !== 'utf8') return {};
  const path = ex.path.split('?')[0] ?? '';
  const placeholder = SCREENSHOT_PATH.test(path) ? '<screenshot>' : SOURCE_PATH.test(path) ? '<source>' : undefined;
  if (!placeholder) return {};
  const value = getKey(tryParseRawJson(ex.responseBody.text), 'value');
  return value?.t === 'str' ? { payload: { node: value, placeholder } } : {};
}

type BodyLine = Exchange | Extract<TraceLine, { type: 'bidi-opened' }>;

export function normalizeTrace(lines: TraceLine[]): NormalizedLine[] {
  const header = lines.find((l): l is TraceHeader => l.type === 'header');
  if (!header) throw new Error('Trace has no header line.');
  const exchanges = lines.filter((l): l is Exchange => l.type === 'exchange').sort((a, b) => a.seq - b.seq);
  const ctx: Context = {
    ...collectIds(exchanges),
    endpoints: [
      { value: header.endpoints.proxy, placeholder: '<proxy>' },
      { value: header.endpoints.server, placeholder: '<server>' },
    ],
  };

  const out: NormalizedLine[] = [{ ...header, endpoints: { proxy: '<proxy>', server: '<server>' } }];
  const body = lines.filter((l): l is BodyLine => l.type !== 'header').sort((a, b) => a.seq - b.seq);
  for (const line of body) {
    if (line.type === 'bidi-opened') {
      // N4: startTime dropped.
      out.push({
        type: 'bidi-opened',
        seq: line.seq,
        path: normalizePath(line.path, ctx),
        status: line.status,
        requestHeaders: normalizeHeaders(line.requestHeaders, ctx),
      });
      continue;
    }
    // N4: startTime and durationMs are not copied.
    out.push({
      type: 'exchange',
      seq: line.seq,
      method: line.method,
      path: normalizePath(line.path, ctx),
      requestHeaders: normalizeHeaders(line.requestHeaders, ctx),
      request: normalizeBody(line.requestBody, ctx),
      status: line.status,
      response: normalizeBody(line.responseBody, ctx, payloadMask(line)),
      ...(line.proxyError ? { proxyError: replaceInText(line.proxyError, ctx) } : {}),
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
