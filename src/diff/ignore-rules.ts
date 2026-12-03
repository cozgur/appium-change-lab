import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../paths.ts';
import type { DivergenceField, IgnoreRule } from './diff.ts';

export const IGNORE_RULES_FILE = join(REPO_ROOT, 'config', 'cross-stack-ignore.json');

const FIELDS: readonly DivergenceField[] = [
  'missing-exchange', 'method', 'path', 'request-headers', 'request-body', 'status', 'body', 'error', 'message', 'value-shape', 'value',
];

/** Loads and validates the cross-stack ignore rules; every rule needs a reason and evidence. */
export function loadIgnoreRules(file = IGNORE_RULES_FILE): IgnoreRule[] {
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as { rules?: unknown };
  if (!Array.isArray(parsed.rules)) throw new Error(`${file}: expected {"rules": [...]}`);
  const ids = new Set<string>();
  return parsed.rules.map((raw, i) => {
    const r = raw as Partial<IgnoreRule>;
    const where = `${file}: rules[${i}]`;
    if (!r.id || typeof r.id !== 'string') throw new Error(`${where}: id is required`);
    if (ids.has(r.id)) throw new Error(`${where}: duplicate id ${r.id}`);
    ids.add(r.id);
    if (!r.reason || typeof r.reason !== 'string') throw new Error(`${where}: reason is required`);
    if (!r.field || !FIELDS.includes(r.field)) throw new Error(`${where}: field must be one of ${FIELDS.join(', ')}`);
    if (!r.evidence || r.evidence.left === undefined || r.evidence.right === undefined) {
      throw new Error(`${where}: evidence {left, right} with a trace sample is required`);
    }
    if (r.path !== undefined) new RegExp(r.path);
    return r as IgnoreRule;
  });
}
