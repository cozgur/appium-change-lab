import type { DiffResult, Incomparable } from '../diff/diff.ts';

export type CellName = 'old-a' | 'old-b' | 'new-a' | 'new-b';
export const CELLS: readonly CellName[] = ['old-a', 'old-b', 'new-a', 'new-b'];

export type CellStatus = 'stable pass' | 'stable fail' | 'unstable';

export interface CellSummary {
  runs: number;
  passes: number;
  status: CellStatus;
  failureRate: number;
}

export function cellStatus(passes: number, runs: number): CellSummary {
  if (runs <= 0) throw new Error('a cell needs at least one run');
  const status: CellStatus = passes === runs ? 'stable pass' : passes === 0 ? 'stable fail' : 'unstable';
  return { runs, passes, status, failureRate: (runs - passes) / runs };
}

export type Verdict =
  | 'app regression'
  | 'stack regression'
  | 'interaction'
  | 'no regression, behaviour change'
  | 'no regression'
  | 'invalid baseline'
  | 'flaky'
  | 'inconclusive';

/** Which pairwise comparison explains each verdict. */
export type Comparison = 'stack@old' | 'stack@new' | 'build@a' | 'build@b';
export const COMPARISON_CELLS: Record<Comparison, [CellName, CellName]> = {
  'stack@old': ['old-a', 'old-b'],
  'stack@new': ['new-a', 'new-b'],
  'build@a': ['old-a', 'new-a'],
  'build@b': ['old-b', 'new-b'],
};

const PRIMARY: Record<Verdict, Comparison | null> = {
  'app regression': 'build@a',
  'stack regression': 'stack@old',
  interaction: 'stack@new',
  'no regression, behaviour change': 'stack@old',
  'no regression': null,
  'invalid baseline': null,
  flaky: 'stack@old',
  inconclusive: 'stack@old',
};

export interface VerdictInput {
  cells: Record<CellName, CellSummary>;
  /** Cross-stack diffs of the representative traces; used only by the all-pass rows. */
  stackDiffs: { old: DiffResult | Incomparable; new: DiffResult | Incomparable };
}

export interface VerdictResult {
  verdict: Verdict;
  /** Decision-table row that fired, as written in docs/brief.md. */
  row: string;
  primaryComparison: Comparison | null;
  /** Failure rate per unstable cell (flaky verdict only). */
  failureRates?: Partial<Record<CellName, number>>;
}

function diverges(d: DiffResult | Incomparable): boolean {
  if (!d.comparable) throw new Error(`cannot compare stacks: ${d.reason} (${d.fields.join(', ')})`);
  return d.firstDivergence !== undefined;
}

/**
 * The verdict table from docs/brief.md, evaluated top to bottom:
 * 1. old+A stable fail                    -> invalid baseline
 * 2. any unstable cell                     -> flaky (failure rates reported)
 * 3. pass pass fail fail                   -> app regression
 * 4. pass fail pass fail                   -> stack regression
 * 5. pass pass pass fail                   -> interaction
 * 6. all pass, A/B traces diverge          -> no regression, behaviour change
 * 7. all pass                              -> no regression
 * 8. anything else                         -> inconclusive
 * Row 1 is checked before row 2: an unusable baseline makes every other cell meaningless,
 * even if it is unstable elsewhere. An unstable old+A is flaky, not an invalid baseline.
 */
export function decideVerdict(input: VerdictInput): VerdictResult {
  const s = (c: CellName) => input.cells[c].status;
  const P = 'stable pass';
  const F = 'stable fail';
  const result = (verdict: Verdict, row: string, extra: Partial<VerdictResult> = {}): VerdictResult => ({
    verdict,
    row,
    primaryComparison: PRIMARY[verdict],
    ...extra,
  });

  if (s('old-a') === F) return result('invalid baseline', 'fail | any | any | any');

  const unstable = CELLS.filter((c) => s(c) === 'unstable');
  if (unstable.length) {
    const failureRates = Object.fromEntries(unstable.map((c) => [c, input.cells[c].failureRate]));
    return result('flaky', 'any unstable cell', { failureRates });
  }

  const pattern = CELLS.map(s).join('|');
  if (pattern === [P, P, F, F].join('|')) return result('app regression', 'pass | pass | fail | fail');
  if (pattern === [P, F, P, F].join('|')) return result('stack regression', 'pass | fail | pass | fail');
  if (pattern === [P, P, P, F].join('|')) return result('interaction', 'pass | pass | pass | fail');
  if (pattern === [P, P, P, P].join('|')) {
    const oldDiverges = diverges(input.stackDiffs.old);
    if (oldDiverges || diverges(input.stackDiffs.new)) {
      return result('no regression, behaviour change', 'pass | pass | pass | pass, A/B traces diverge', {
        primaryComparison: oldDiverges ? 'stack@old' : 'stack@new',
      });
    }
    return result('no regression', 'pass | pass | pass | pass');
  }
  return result('inconclusive', 'anything else');
}
