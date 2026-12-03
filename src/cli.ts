import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { SCENARIOS } from '../scenarios/index.ts';
import { checkDeterminism } from './determinism.ts';
import { checkFailureEvidence } from './evidence.ts';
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
  acl check-failure-evidence --dir <run dir> --scenario <name> [--stack a|b|all]`;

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
