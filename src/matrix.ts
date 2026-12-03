import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Scenario } from '../scenarios/types.ts';
import type { Build } from './builds.ts';
import { diffTraces, type DiffResult, type Incomparable } from './diff/diff.ts';
import { IGNORE_RULES_FILE, loadIgnoreRules } from './diff/ignore-rules.ts';
import type { NormalizedLine } from './normalize/normalize.ts';
import { runOnce, type RunResult } from './runner.ts';
import { collectStackInfo, type StackId } from './stack.ts';
import {
  CELLS,
  COMPARISON_CELLS,
  cellStatus,
  decideVerdict,
  type CellName,
  type CellSummary,
  type Comparison,
  type VerdictResult,
} from './verdict/verdict.ts';

export const VERDICT_VERSION = 1;

const CELL_STACK: Record<CellName, StackId> = { 'old-a': 'a', 'old-b': 'b', 'new-a': 'a', 'new-b': 'b' };
const CELL_BUILD: Record<CellName, 'old' | 'new'> = { 'old-a': 'old', 'old-b': 'old', 'new-a': 'new', 'new-b': 'new' };

export interface MatrixOptions {
  scenario: Scenario;
  builds: { old: Build; new: Build };
  repeat: number;
  outDir: string;
  port: number;
  onRun?: (cell: CellName, run: string, r: RunResult) => void;
}

interface RunRecord {
  run: string;
  status: RunResult['status'];
  error?: string;
  /** Paths relative to the verdict file's directory. */
  files: Record<string, string>;
}

export interface CellReport extends CellSummary {
  stack: StackId;
  build: string;
  /** Whether all runs of the cell produced byte-identical normalized traces. */
  traceConsistent: boolean;
  /** Run whose trace represents the cell in comparisons. */
  representativeRun: string;
  runRecords: RunRecord[];
}

export interface VerdictFile {
  verdictVersion: number;
  scenario: string;
  builds: { old: string; new: string };
  /** Every recorded stack variable that differs between A and B. */
  differingVariables: { name: string; a: unknown; b: unknown }[];
  cells: Record<CellName, CellReport>;
  verdict: VerdictResult['verdict'];
  row: string;
  primaryComparison: Comparison | null;
  failureRates?: VerdictResult['failureRates'];
  firstDivergence: (DiffResult['firstDivergence'] & { comparison: Comparison; evidence: Record<string, string> }) | null;
  comparisons: Record<Comparison, DiffResult | Incomparable>;
  ignoreRulesFile: string;
  warnings: string[];
  durationMs: number;
}

function differingVariables(): VerdictFile['differingVariables'] {
  const a = collectStackInfo('a');
  const b = collectStackInfo('b');
  const out: VerdictFile['differingVariables'] = [];
  const cmp = (name: string, x: unknown, y: unknown) => {
    if (JSON.stringify(x) !== JSON.stringify(y)) out.push({ name, a: x, b: y });
  };
  cmp('node', a.node, b.node);
  for (const k of new Set([...Object.keys(a.client), ...Object.keys(b.client)])) cmp(`client.${k}`, a.client[k], b.client[k]);
  for (const k of new Set([...Object.keys(a.packages), ...Object.keys(b.packages)])) cmp(`package.${k}`, a.packages[k], b.packages[k]);
  cmp('lockfileSha256', a.lockfileSha256, b.lockfileSha256);
  return out;
}

function readNormalized(runDir: string): NormalizedLine[] | undefined {
  const f = join(runDir, 'trace.normalized.jsonl');
  if (!existsSync(f)) return undefined;
  return readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as NormalizedLine);
}

/** Runs the 2x2 matrix (interleaved: every cell once per round) and writes verdict.json. */
export async function runMatrix(opts: MatrixOptions): Promise<VerdictFile> {
  const started = Date.now();
  const scenarioDir = join(opts.outDir, opts.scenario.name);
  for (let r = 1; r <= opts.repeat; r++) {
    for (const cell of CELLS) {
      const run = `run-${r}`;
      const result = await runOnce({
        scenario: opts.scenario,
        stackId: CELL_STACK[cell],
        runDir: join(scenarioDir, cell, run),
        port: opts.port,
        mode: 'proxy',
        build: opts.builds[CELL_BUILD[cell]],
      });
      opts.onRun?.(cell, run, result);
    }
  }
  const verdict = computeVerdict(scenarioDir, opts.scenario.name, { old: opts.builds.old.name, new: opts.builds.new.name });
  verdict.durationMs = Date.now() - started;
  writeFileSync(join(scenarioDir, 'verdict.json'), `${JSON.stringify(verdict, null, 2)}\n`);
  return verdict;
}

/** Recomputes the verdict from recorded runs: <scenarioDir>/<cell>/<run>/result.json. */
export function computeVerdict(scenarioDir: string, scenario: string, builds: { old: string; new: string }): VerdictFile {
  const warnings: string[] = [];
  const cells = {} as Record<CellName, CellReport>;
  const traces = {} as Record<CellName, NormalizedLine[] | undefined>;

  for (const cell of CELLS) {
    const cellDir = join(scenarioDir, cell);
    const runNames = existsSync(cellDir)
      ? readdirSync(cellDir).filter((r) => existsSync(join(cellDir, r, 'result.json'))).sort((x, y) => Number(x.split('-')[1]) - Number(y.split('-')[1]))
      : [];
    if (runNames.length === 0) throw new Error(`no runs for cell ${cell} in ${scenarioDir}`);
    const runs: RunRecord[] = runNames.map((run) => {
      const r = JSON.parse(readFileSync(join(cellDir, run, 'result.json'), 'utf8')) as RunResult;
      const files = Object.fromEntries(
        Object.entries(r.files).filter(([, v]) => v).map(([k, v]) => [k, relative(scenarioDir, join(cellDir, run, v as string))]),
      );
      return { run, status: r.status, ...(r.error ? { error: r.error } : {}), files };
    });
    const passes = runs.filter((r) => r.status === 'pass').length;
    const normalized = runNames.map((run) => {
      const f = join(cellDir, run, 'trace.normalized.jsonl');
      return existsSync(f) ? readFileSync(f, 'utf8') : null;
    });
    const traceConsistent = normalized.every((t) => t === normalized[0]);
    if (!traceConsistent) warnings.push(`${cell}: normalized traces differ between runs; comparisons use ${runNames[0]}`);
    cells[cell] = {
      ...cellStatus(passes, runs.length),
      runRecords: runs,
      stack: CELL_STACK[cell],
      build: builds[CELL_BUILD[cell]],
      traceConsistent,
      representativeRun: runNames[0] as string,
    };
    traces[cell] = readNormalized(join(cellDir, runNames[0] as string));
  }

  const rules = loadIgnoreRules();
  const comparisons = {} as Record<Comparison, DiffResult | Incomparable>;
  for (const [name, [l, r]] of Object.entries(COMPARISON_CELLS) as [Comparison, [CellName, CellName]][]) {
    const lt = traces[l];
    const rt = traces[r];
    comparisons[name] = lt && rt ? diffTraces(lt, rt, rules) : { comparable: false, reason: 'missing normalized trace', fields: [] };
  }

  const decided = decideVerdict({ cells, stackDiffs: { old: comparisons['stack@old'], new: comparisons['stack@new'] } });
  let firstDivergence: VerdictFile['firstDivergence'] = null;
  if (decided.primaryComparison) {
    const d = comparisons[decided.primaryComparison];
    if (d.comparable && d.firstDivergence) {
      const [l, r] = COMPARISON_CELLS[decided.primaryComparison];
      const ev = (cell: CellName) => cells[cell].runRecords.find((x) => x.run === cells[cell].representativeRun)?.files ?? {};
      firstDivergence = {
        ...d.firstDivergence,
        comparison: decided.primaryComparison,
        evidence: Object.fromEntries([
          ...Object.entries(ev(l)).map(([k, v]) => [`${l}.${k}`, v]),
          ...Object.entries(ev(r)).map(([k, v]) => [`${r}.${k}`, v]),
        ]),
      };
    }
  }

  return {
    verdictVersion: VERDICT_VERSION,
    scenario,
    builds,
    differingVariables: differingVariables(),
    cells,
    verdict: decided.verdict,
    row: decided.row,
    primaryComparison: decided.primaryComparison,
    ...(decided.failureRates ? { failureRates: decided.failureRates } : {}),
    firstDivergence,
    comparisons,
    ignoreRulesFile: relative(process.cwd(), IGNORE_RULES_FILE),
    warnings,
    durationMs: 0,
  };
}
