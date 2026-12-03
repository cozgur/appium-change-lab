import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface CellDeterminism {
  scenario: string;
  stack: string;
  runs: string[];
  identical: boolean;
  /** First differing line (1-based) between the first run and the first run that differs. */
  firstDifference?: { against: string; line: number; expected: string; actual: string };
  problem?: string;
}

const NORMALIZED = 'trace.normalized.jsonl';

/**
 * Compares the normalized traces of all proxied runs of each cell byte for byte.
 * Layout: <dir>/<scenario>/<stack>/<run>/trace.normalized.jsonl
 */
export function checkDeterminism(dir: string, minRuns = 2): CellDeterminism[] {
  const results: CellDeterminism[] = [];
  for (const scenario of readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    const scenarioDir = join(dir, scenario.name);
    for (const stack of readdirSync(scenarioDir, { withFileTypes: true }).filter((d) => d.isDirectory())) {
      const stackPath = join(scenarioDir, stack.name);
      const runs = readdirSync(stackPath, { withFileTypes: true })
        .filter((d) => d.isDirectory() && existsSync(join(stackPath, d.name, NORMALIZED)))
        .map((d) => d.name)
        .sort();
      const cell: CellDeterminism = { scenario: scenario.name, stack: stack.name, runs, identical: false };
      results.push(cell);
      if (runs.length < minRuns) {
        cell.problem = `need at least ${minRuns} proxied runs, found ${runs.length}`;
        continue;
      }
      const [first, ...others] = runs.map((r) => ({ run: r, text: readFileSync(join(stackPath, r, NORMALIZED), 'utf8') }));
      if (!first) continue;
      cell.identical = true;
      for (const other of others) {
        if (other.text === first.text) continue;
        cell.identical = false;
        const a = first.text.split('\n');
        const b = other.text.split('\n');
        const line = a.findIndex((l, i) => l !== b[i]);
        const at = line === -1 ? a.length : line;
        cell.firstDifference = { against: other.run, line: at + 1, expected: a[at] ?? '<eof>', actual: b[at] ?? '<eof>' };
        break;
      }
    }
  }
  return results;
}
