import type { EnvironmentFingerprint } from '../device.ts';
import { getKey, rawText, shapeOf, tryParseRawJson, type JsonNode } from '../json/raw-json.ts';
import type { NormalizedBody, NormalizedExchange, NormalizedLine } from '../normalize/normalize.ts';
import type { TraceHeader } from '../trace/types.ts';

/**
 * Aligns two normalized traces in sequence order and finds the first divergence.
 *
 * Request divergence: the client took a different path (method, path, recorded headers or
 * body differ, or one trace has an exchange the other lacks). Response divergence: the
 * same request got a different answer (status, W3C error code, message, or value: exact
 * literal text for primitives, shape for objects and arrays, where integer and decimal
 * number literals are different shapes). A non-JSON response body is compared exactly.
 *
 * Differences matched by an ignore rule are listed with their reason; nothing is dropped.
 */

export type DivergenceField =
  | 'missing-exchange'
  | 'method'
  | 'path'
  | 'request-headers'
  | 'request-body'
  | 'status'
  | 'body'
  | 'error'
  | 'message'
  | 'value-shape'
  | 'value';

export interface Difference {
  /** 1-based position of the exchange in both traces after alignment. */
  index: number;
  kind: 'request' | 'response';
  field: DivergenceField;
  method: string;
  path: string;
  left: unknown;
  right: unknown;
}

export interface IgnoredDifference extends Difference {
  rule: string;
  reason: string;
}

export interface IgnoreRule {
  id: string;
  reason: string;
  /** Exact HTTP method, or omitted for any. */
  method?: string;
  /** Regular expression over the normalized path, or omitted for any. */
  path?: string;
  field: DivergenceField;
  /** A trace sample showing the difference: the two normalized exchanges. */
  evidence: { left: unknown; right: unknown };
}

export interface DiffResult {
  comparable: true;
  identical: boolean;
  firstDivergence?: Difference & { label: 'request divergence' | 'response divergence' };
  ignored: IgnoredDifference[];
  exchanges: { left: number; right: number };
}

export interface Incomparable {
  comparable: false;
  reason: string;
  fields: string[];
}

/** Fingerprint fields that must match for two traces to be compared. */
const FINGERPRINT_FIELDS = ['abi', 'apiLevel', 'systemImage', 'systemImageRevision', 'buildFingerprint'] as const;

export function fingerprintMismatch(a: EnvironmentFingerprint, b: EnvironmentFingerprint): string[] {
  return FINGERPRINT_FIELDS.filter((f) => a[f] !== b[f]);
}

interface ParsedResponse {
  text: string;
  value?: JsonNode;
  error?: string;
  message?: string;
}

/** Response view: W3C bodies wrap everything in `value`; error and message live inside it. */
function parseResponse(body: NormalizedBody): ParsedResponse | undefined {
  if (!body.json) return undefined;
  const root = tryParseRawJson(body.text);
  if (!root) return undefined;
  const value = getKey(root, 'value') ?? root;
  const err = getKey(value, 'error');
  const msg = getKey(value, 'message');
  return {
    text: body.text,
    value,
    ...(err ? { error: rawText(body.text, err) } : {}),
    ...(msg ? { message: rawText(body.text, msg) } : {}),
  };
}

function isPrimitive(n: JsonNode): boolean {
  return n.t === 'str' || n.t === 'num' || n.t === 'lit';
}

function sameBody(a: NormalizedBody, b: NormalizedBody): boolean {
  return a.encoding === b.encoding && a.text === b.text;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** All differences of one aligned pair, in priority order (request first). */
function compareExchange(index: number, l: NormalizedExchange, r: NormalizedExchange): Difference[] {
  const base = { index, method: l.method, path: l.path };
  const diffs: Difference[] = [];
  if (l.method !== r.method) diffs.push({ ...base, kind: 'request', field: 'method', left: l.method, right: r.method });
  if (l.path !== r.path) diffs.push({ ...base, kind: 'request', field: 'path', left: l.path, right: r.path });
  if (!sameJson(l.requestHeaders, r.requestHeaders)) {
    diffs.push({ ...base, kind: 'request', field: 'request-headers', left: l.requestHeaders, right: r.requestHeaders });
  }
  if (!sameBody(l.request, r.request)) diffs.push({ ...base, kind: 'request', field: 'request-body', left: l.request.text, right: r.request.text });
  if (diffs.length) return diffs;

  if (l.status !== r.status) diffs.push({ ...base, kind: 'response', field: 'status', left: l.status, right: r.status });
  const lp = parseResponse(l.response);
  const rp = parseResponse(r.response);
  if (!lp || !rp) {
    if (!sameBody(l.response, r.response)) diffs.push({ ...base, kind: 'response', field: 'body', left: l.response.text, right: r.response.text });
    return diffs;
  }
  if (lp.error !== rp.error) diffs.push({ ...base, kind: 'response', field: 'error', left: lp.error, right: rp.error });
  if (lp.message !== rp.message) diffs.push({ ...base, kind: 'response', field: 'message', left: lp.message, right: rp.message });
  const lv = lp.value as JsonNode;
  const rv = rp.value as JsonNode;
  if (isPrimitive(lv) && isPrimitive(rv)) {
    const a = rawText(lp.text, lv);
    const b = rawText(rp.text, rv);
    if (a !== b) diffs.push({ ...base, kind: 'response', field: 'value', left: a, right: b });
  } else {
    const a = shapeOf(lp.text, lv);
    const b = shapeOf(rp.text, rv);
    if (!sameJson(a, b)) diffs.push({ ...base, kind: 'response', field: 'value-shape', left: a, right: b });
  }
  return diffs;
}

function matchRule(d: Difference, rules: readonly IgnoreRule[]): IgnoreRule | undefined {
  return rules.find(
    (r) => r.field === d.field && (!r.method || r.method === d.method) && (!r.path || new RegExp(r.path).test(d.path)),
  );
}

function header(lines: NormalizedLine[]): TraceHeader {
  const h = lines.find((l): l is TraceHeader => l.type === 'header');
  if (!h) throw new Error('trace has no header');
  return h;
}

export function diffTraces(left: NormalizedLine[], right: NormalizedLine[], rules: readonly IgnoreRule[] = []): DiffResult | Incomparable {
  const mismatch = fingerprintMismatch(header(left).environment, header(right).environment);
  if (mismatch.length) {
    return { comparable: false, reason: 'environment fingerprints differ', fields: mismatch };
  }
  const le = left.filter((l): l is NormalizedExchange => l.type === 'exchange');
  const re = right.filter((l): l is NormalizedExchange => l.type === 'exchange');
  const ignored: IgnoredDifference[] = [];
  let first: DiffResult['firstDivergence'];

  const n = Math.max(le.length, re.length);
  for (let i = 0; i < n; i++) {
    const l = le[i];
    const r = re[i];
    let diffs: Difference[];
    if (!l || !r) {
      const present = (l ?? r) as NormalizedExchange;
      diffs = [{
        index: i + 1,
        kind: 'request',
        field: 'missing-exchange',
        method: present.method,
        path: present.path,
        left: l ? `${l.method} ${l.path}` : null,
        right: r ? `${r.method} ${r.path}` : null,
      }];
    } else {
      diffs = compareExchange(i + 1, l, r);
    }
    for (const d of diffs) {
      const rule = matchRule(d, rules);
      if (rule) {
        ignored.push({ ...d, rule: rule.id, reason: rule.reason });
      } else if (!first) {
        first = { ...d, label: d.kind === 'request' ? 'request divergence' : 'response divergence' };
      }
    }
    // After a request divergence the clients are on different paths; later pairs are not aligned.
    if (first?.kind === 'request') break;
  }

  return {
    comparable: true,
    identical: !first && ignored.length === 0,
    ...(first ? { firstDivergence: first } : {}),
    ignored,
    exchanges: { left: le.length, right: re.length },
  };
}
