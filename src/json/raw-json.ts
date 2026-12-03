/**
 * Lossless JSON parse: every node keeps its byte span in the source text, numbers keep
 * their literal text, duplicate keys and key order are kept. Normalization edits the
 * source text at these spans instead of re-serializing, so no formatting difference
 * between stacks (5000 vs 5000.0, escapes, duplicates, key order) is ever erased.
 */

export type JsonNode =
  | { t: 'obj'; start: number; end: number; entries: { key: string; value: JsonNode }[] }
  | { t: 'arr'; start: number; end: number; items: JsonNode[] }
  | { t: 'str'; start: number; end: number; value: string }
  | { t: 'num'; start: number; end: number }
  | { t: 'lit'; start: number; end: number };

export class JsonSyntaxError extends Error {}

export function parseRawJson(text: string): JsonNode {
  let i = 0;
  const ws = () => {
    while (i < text.length && ' \t\n\r'.includes(text[i] as string)) i++;
  };
  const fail = (what: string): never => {
    throw new JsonSyntaxError(`${what} at ${i}`);
  };
  const str = (): { t: 'str'; start: number; end: number; value: string } => {
    const start = i;
    if (text[i] !== '"') fail('expected string');
    i++;
    while (i < text.length && text[i] !== '"') {
      if (text[i] === '\\') i++;
      i++;
    }
    if (i >= text.length) fail('unterminated string');
    i++;
    let value: string;
    try {
      value = JSON.parse(text.slice(start, i)) as string;
    } catch {
      return fail('invalid string');
    }
    return { t: 'str', start, end: i, value };
  };
  const value = (): JsonNode => {
    ws();
    const start = i;
    const c = text[i];
    if (c === '{') {
      i++;
      const entries: { key: string; value: JsonNode }[] = [];
      ws();
      if (text[i] === '}') {
        i++;
        return { t: 'obj', start, end: i, entries };
      }
      for (;;) {
        ws();
        const key = str().value;
        ws();
        if (text[i] !== ':') fail('expected :');
        i++;
        entries.push({ key, value: value() });
        ws();
        if (text[i] === ',') {
          i++;
          continue;
        }
        if (text[i] === '}') {
          i++;
          return { t: 'obj', start, end: i, entries };
        }
        fail('expected , or }');
      }
    }
    if (c === '[') {
      i++;
      const items: JsonNode[] = [];
      ws();
      if (text[i] === ']') {
        i++;
        return { t: 'arr', start, end: i, items };
      }
      for (;;) {
        items.push(value());
        ws();
        if (text[i] === ',') {
          i++;
          continue;
        }
        if (text[i] === ']') {
          i++;
          return { t: 'arr', start, end: i, items };
        }
        fail('expected , or ]');
      }
    }
    if (c === '"') return str();
    const num = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i));
    if (num) {
      i += num[0].length;
      return { t: 'num', start, end: i };
    }
    for (const lit of ['true', 'false', 'null']) {
      if (text.startsWith(lit, i)) {
        i += lit.length;
        return { t: 'lit', start, end: i };
      }
    }
    return fail('unexpected token');
  };
  const root = value();
  ws();
  if (i !== text.length) fail('trailing data');
  return root;
}

export function tryParseRawJson(text: string): JsonNode | undefined {
  try {
    return parseRawJson(text);
  } catch (err) {
    if (err instanceof JsonSyntaxError) return undefined;
    throw err;
  }
}

/** First entry with this key (W3C bodies normally have unique keys; duplicates stay visible elsewhere). */
export function getKey(node: JsonNode | undefined, key: string): JsonNode | undefined {
  return node?.t === 'obj' ? node.entries.find((e) => e.key === key)?.value : undefined;
}

export function walk(node: JsonNode, visit: (n: JsonNode, parentKey: string | undefined) => void, parentKey?: string): void {
  visit(node, parentKey);
  if (node.t === 'obj') for (const e of node.entries) walk(e.value, visit, e.key);
  else if (node.t === 'arr') for (const item of node.items) walk(item, visit, parentKey);
}

export interface Edit {
  start: number;
  end: number;
  text: string;
}

/** Applies non-overlapping edits; later edits inside an earlier span are dropped. */
export function applyEdits(text: string, edits: Edit[]): string {
  const sorted = [...edits].sort((a, b) => a.start - b.start || b.end - a.end);
  let out = '';
  let pos = 0;
  for (const e of sorted) {
    if (e.start < pos) continue;
    out += text.slice(pos, e.start) + e.text;
    pos = e.end;
  }
  return out + text.slice(pos);
}

/** Shape used by the diff: types recursively; numbers split into integer and decimal literals. */
export function shapeOf(text: string, node: JsonNode): unknown {
  switch (node.t) {
    case 'obj':
      return node.entries
        .map((e) => [e.key, shapeOf(text, e.value)] as const)
        .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    case 'arr':
      return node.items.map((n) => shapeOf(text, n));
    case 'str':
      return 'string';
    case 'num':
      return /^-?\d+$/.test(text.slice(node.start, node.end)) ? 'integer' : 'decimal';
    case 'lit':
      return text.slice(node.start, node.end) === 'null' ? 'null' : 'boolean';
  }
}

export function rawText(text: string, node: JsonNode): string {
  return text.slice(node.start, node.end);
}
