import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { SCENARIOS } from '../scenarios/index.ts';
import { checkDeterminism } from './determinism.ts';
import { getBuild } from './builds.ts';
import { checkFailureEvidence } from './evidence.ts';
import { computeVerdict, runMatrix, type VerdictFile } from './matrix.ts';
import { RUNS_DIR } from './paths.ts';
import { runOnce, type RunMode } from './runner.ts';
import { assertPinnedNode, isStackId, STACK_IDS, writeStackInfo, type StackId } from './stack.ts';

function parseStacks(value: string | undefined): StackId[] {
  if (!value || value === 'all') return [...STACK_IDS];
  const ids = value.split(',');
  for (const id of ids) {
    if (!isStackId(id)) throw new Error(`Unknown stack "${id}". Known: ${STACK_IDS.join(', ')}.`);
  }
  if (new Set(ids).size !== ids.length) throw new Error(`Duplicate stack in "${value}".`);
  return ids as StackId[];
}

function parsePositiveInt(name: string, value: string, max: number): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`Invalid --${name} "${value}".`);
  return n;
}

const USAGE = `Usage:
  acl stack-info [--stack a|b|all]
  acl run --scenario <name> [--stack a|b|all] [--repeat n] [--no-proxy] [--out dir] [--port n]
  acl check-determinism --dir <run dir>
  acl check-failure-evidence --dir <run dir> --scenario <name> [--stack a|b|all]
  acl matrix --scenario <name> [--old-build b] [--new-build b] [--repeat 5] [--out dir] [--port n]
  acl verdict --dir <run dir> --scenario <name> [--old-build b] [--new-build b]
  acl expect-verdict --file <verdict.json> --verdict <text> [--divergence <kind>:<field>:<index>]`;

function printVerdict(v: VerdictFile): void {
  for (const [cell, c] of Object.entries(v.cells)) {
    console.log(`  ${cell}: ${c.status} (${c.passes}/${c.runs})${c.traceConsistent ? '' : ' [traces differ between runs]'}`);
  }
  console.log(`  verdict: ${v.verdict}  [row: ${v.row}]`);
  const d = v.firstDivergence;
  if (d) {
    console.log(`  first divergence (${d.comparison}): ${d.label} at exchange ${d.index} ${d.method} ${d.path}, ${d.field}: ${JSON.stringify(d.left)} -> ${JSON.stringify(d.right)}`);
  }
  for (const w of v.warnings) console.log(`  warning: ${w}`);
  if (v.durationMs) console.log(`  duration: ${Math.round(v.durationMs / 1000)} s`);
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  const { values } = parseArgs({
    args: rest,
    allowNegative: true,
    options: {
      stack: { type: 'string' },
      scenario: { type: 'string' },
      out: { type: 'string' },
      dir: { type: 'string' },
      port: { type: 'string', default: '4723' },
      repeat: { type: 'string', default: '1' },
      proxy: { type: 'boolean', default: true },
      'old-build': { type: 'string', default: 'system-settings' },
      'new-build': { type: 'string', default: 'system-settings' },
      file: { type: 'string' },
      verdict: { type: 'string' },
      divergence: { type: 'string' },
    },
  });

  switch (command) {
    case 'stack-info': {
      for (const id of parseStacks(values.stack)) {
        const info = writeStackInfo(id);
        console.log(`stacks/${id}/stack.json: appium ${info.packages.appium?.join(',')}, ` +
          `uiautomator2 ${info.packages['appium-uiautomator2-driver']?.join(',')}`);
      }
      return 0;
    }
    case 'run': {
      assertPinnedNode();
      const scenario = values.scenario ? SCENARIOS[values.scenario] : undefined;
      if (!scenario) throw new Error(`--scenario must be one of: ${Object.keys(SCENARIOS).join(', ')}.`);
      const stacks = parseStacks(values.stack);
      const port = parsePositiveInt('port', values.port, 65535);
      const repeat = parsePositiveInt('repeat', values.repeat, 50);
      const mode: RunMode = values.proxy ? 'proxy' : 'direct';
      const outDir = values.out ?? join(RUNS_DIR, new Date().toISOString().replace(/[:.]/g, '-'));
      let failed = 0;
      // Stacks are interleaved (a, b, a, b) so leftover device state would show up as nondeterminism.
      for (let r = 1; r <= repeat; r++) {
        for (const id of stacks) {
          const runName = `${mode}-${r}`;
          const result = await runOnce({ scenario, stackId: id, runDir: join(outDir, scenario.name, id, runName), port, mode });
          console.log(`[${id} ${runName}] ${scenario.name}: ${result.status.toUpperCase()} (${result.durationMs} ms)`);
          for (const a of result.assertions) console.log(`  ${a.pass ? 'ok  ' : 'FAIL'} ${a.name}${a.detail ? ` (${a.detail})` : ''}`);
          if (result.error) console.log(`  error: ${result.error}`);
          if (result.cleanupError) console.log(`  cleanup error: ${result.cleanupError}`);
          if (result.captureError) console.log(`  capture error: ${result.captureError}`);
          if (result.status !== 'pass') failed++;
        }
      }
      console.log(`results: ${outDir}`);
      return failed === 0 ? 0 : 1;
    }
    case 'check-determinism': {
      if (!values.dir) throw new Error('--dir is required.');
      const cells = checkDeterminism(values.dir);
      writeFileSync(join(values.dir, 'determinism.json'), `${JSON.stringify(cells, null, 2)}\n`);
      let bad = 0;
      for (const c of cells) {
        const label = `${c.scenario}/${c.stack} (${c.runs.join(', ')})`;
        if (c.identical) {
          console.log(`identical   ${label}`);
          continue;
        }
        bad++;
        console.log(`DIFFERENT   ${label}${c.problem ? `: ${c.problem}` : ''}`);
        if (c.firstDifference) {
          const d = c.firstDifference;
          console.log(`  first difference vs ${d.against}, line ${d.line}:`);
          console.log(`  - ${d.expected.slice(0, 600)}`);
          console.log(`  + ${d.actual.slice(0, 600)}`);
        }
      }
      if (cells.length === 0) {
        console.log('no cells found');
        return 1;
      }
      return bad === 0 ? 0 : 1;
    }
    case 'check-failure-evidence': {
      if (!values.dir || !values.scenario) throw new Error('--dir and --scenario are required.');
      const checks = checkFailureEvidence(values.dir, values.scenario, parseStacks(values.stack));
      for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.run}${c.problems.length ? `: ${c.problems.join('; ')}` : ''}`);
      return checks.length > 0 && checks.every((c) => c.ok) ? 0 : 1;
    }
    case 'matrix': {
      assertPinnedNode();
      const scenario = values.scenario ? SCENARIOS[values.scenario] : undefined;
      if (!scenario) throw new Error(`--scenario must be one of: ${Object.keys(SCENARIOS).join(', ')}.`);
      const repeat = parsePositiveInt('repeat', values.repeat === '1' ? '5' : values.repeat, 50);
      const outDir = values.out ?? join(RUNS_DIR, new Date().toISOString().replace(/[:.]/g, '-'));
      const verdict = await runMatrix({
        scenario,
        builds: { old: getBuild(values['old-build']), new: getBuild(values['new-build']) },
        repeat,
        outDir,
        port: parsePositiveInt('port', values.port, 65535),
        onRun: (cell, run, r) => console.log(`[${cell} ${run}] ${scenario.name}: ${r.status.toUpperCase()} (${r.durationMs} ms)${r.error ? ` error: ${r.error}` : ''}`),
      });
      printVerdict(verdict);
      console.log(`verdict: ${join(outDir, scenario.name, 'verdict.json')}`);
      return 0;
    }
    case 'verdict': {
      if (!values.dir || !values.scenario) throw new Error('--dir and --scenario are required.');
      const scenarioDir = join(values.dir, values.scenario);
      const verdict = computeVerdict(scenarioDir, values.scenario, { old: values['old-build'], new: values['new-build'] });
      writeFileSync(join(scenarioDir, 'verdict.json'), `${JSON.stringify(verdict, null, 2)}\n`);
      printVerdict(verdict);
      return 0;
    }
    case 'expect-verdict': {
      if (!values.file || !values.verdict) throw new Error('--file and --verdict are required.');
      const v = JSON.parse(readFileSync(values.file, 'utf8')) as VerdictFile;
      const problems: string[] = [];
      if (v.verdict !== values.verdict) problems.push(`verdict is "${v.verdict}", expected "${values.verdict}"`);
      if (values.divergence) {
        const [kind, field, index] = values.divergence.split(':');
        const d = v.firstDivergence;
        const got = d ? `${d.kind}:${d.field}:${d.index}` : 'none';
        if (got !== `${kind}:${field}:${index}`) problems.push(`first divergence is ${got}, expected ${values.divergence}`);
      } else if (v.firstDivergence) {
        problems.push(`unexpected first divergence ${v.firstDivergence.kind}:${v.firstDivergence.field}:${v.firstDivergence.index}`);
      }
      console.log(`${problems.length ? 'FAIL' : 'ok  '} ${v.scenario}: ${v.verdict}${problems.length ? ` (${problems.join('; ')})` : ''}`);
      return problems.length ? 1 : 0;
    }
    default:
      console.error(USAGE);
      return 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
