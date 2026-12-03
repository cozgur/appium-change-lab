import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { remote } from 'webdriverio';
import { SCENARIOS } from '../scenarios/index.ts';
import type { Assertion } from '../scenarios/types.ts';
import { startAppium } from './appium-server.ts';
import { environmentFingerprint, singleDeviceSerial, type EnvironmentFingerprint } from './device.ts';
import { RUNS_DIR } from './paths.ts';
import { assertPinnedNode, collectStackInfo, isStackId, STACK_IDS, writeStackInfo, type StackId, type StackInfo } from './stack.ts';

interface CellResult {
  scenario: string;
  stack: StackInfo;
  environment: EnvironmentFingerprint;
  startedAt: string;
  durationMs: number;
  status: 'pass' | 'fail';
  assertions: Assertion[];
  error?: string;
  serverLog: string;
}

function parseStacks(value: string | undefined): StackId[] {
  if (!value || value === 'all') return [...STACK_IDS];
  const ids = value.split(',');
  for (const id of ids) {
    if (!isStackId(id)) throw new Error(`Unknown stack "${id}". Known: ${STACK_IDS.join(', ')}.`);
  }
  return ids as StackId[];
}

async function runCell(scenarioName: string, stackId: StackId, outDir: string, port: number): Promise<CellResult> {
  const scenario = SCENARIOS[scenarioName];
  if (!scenario) throw new Error(`Unknown scenario "${scenarioName}". Known: ${Object.keys(SCENARIOS).join(', ')}.`);

  const cellDir = join(outDir, scenarioName, stackId);
  mkdirSync(cellDir, { recursive: true });
  const serverLog = join(cellDir, 'server.log');
  const serial = await singleDeviceSerial();
  const environment = await environmentFingerprint(serial);
  const stack = collectStackInfo(stackId);

  const startedAt = new Date();
  let assertions: Assertion[] = [];
  let error: string | undefined;
  const server = await startAppium({ stack: stackId, port, logFile: serverLog });
  try {
    const browser = await remote({
      hostname: '127.0.0.1',
      port,
      path: '/',
      logLevel: 'warn',
      connectionRetryCount: 0,
      capabilities: { ...scenario.capabilities, 'appium:udid': serial },
    });
    try {
      assertions = await scenario.run(browser);
    } finally {
      await browser.deleteSession();
    }
  } catch (err) {
    error = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  } finally {
    await server.stop();
  }

  const status = !error && assertions.length > 0 && assertions.every((a) => a.pass) ? 'pass' : 'fail';
  const result: CellResult = {
    scenario: scenarioName,
    stack,
    environment,
    startedAt: startedAt.toISOString(),
    durationMs: Date.now() - startedAt.getTime(),
    status,
    assertions,
    ...(error ? { error } : {}),
    serverLog: 'server.log',
  };
  writeFileSync(join(cellDir, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  const { values } = parseArgs({
    args: rest,
    options: {
      stack: { type: 'string' },
      scenario: { type: 'string' },
      out: { type: 'string' },
      port: { type: 'string', default: '4723' },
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
      if (!values.scenario) throw new Error('--scenario is required.');
      const outDir = values.out ?? join(RUNS_DIR, new Date().toISOString().replace(/[:.]/g, '-'));
      let failed = 0;
      for (const id of parseStacks(values.stack)) {
        const result = await runCell(values.scenario, id, outDir, Number(values.port));
        console.log(`[${id}] ${values.scenario}: ${result.status.toUpperCase()} (${result.durationMs} ms)`);
        for (const a of result.assertions) console.log(`  ${a.pass ? 'ok  ' : 'FAIL'} ${a.name}${a.detail ? ` (${a.detail})` : ''}`);
        if (result.error) console.log(`  error: ${result.error}`);
        if (result.status !== 'pass') failed++;
      }
      console.log(`results: ${outDir}`);
      return failed === 0 ? 0 : 1;
    }
    default:
      console.error('Usage: acl <stack-info|run> [--stack a|b|all] [--scenario name] [--out dir] [--port n]');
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
