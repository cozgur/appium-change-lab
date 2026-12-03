import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { remote } from 'webdriverio';
import { SCENARIOS } from '../scenarios/index.ts';
import type { Assertion, Scenario } from '../scenarios/types.ts';
import { startAppium, type AppiumServer } from './appium-server.ts';
import {
  APPIUM_HELPER_PACKAGES,
  environmentFingerprint,
  forceStop,
  installedVersions,
  removeAppiumHelpers,
  singleDeviceSerial,
  type EnvironmentFingerprint,
} from './device.ts';
import { RUNS_DIR } from './paths.ts';
import { assertPinnedNode, collectStackInfo, isStackId, STACK_IDS, writeStackInfo, type StackId, type StackInfo } from './stack.ts';

interface CellResult {
  scenario: string;
  stack: StackInfo;
  /** Node actually running the CLI and the Appium child (process.execPath). */
  runtime: { node: string };
  environment?: EnvironmentFingerprint;
  /** versionName of the driver's helper apps on the device after session start. */
  devicePackages?: Record<string, string | null>;
  startedAt: string;
  durationMs: number;
  status: 'pass' | 'fail';
  assertions: Assertion[];
  /** Root cause when the run could not complete (startup, session, or a step threw). */
  error?: string;
  /** Failure while ending the session; recorded separately so it never hides `error`. */
  cleanupError?: string;
  serverLog: string;
}

function errorText(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}

function parseStacks(value: string | undefined): StackId[] {
  if (!value || value === 'all') return [...STACK_IDS];
  const ids = value.split(',');
  for (const id of ids) {
    if (!isStackId(id)) throw new Error(`Unknown stack "${id}". Known: ${STACK_IDS.join(', ')}.`);
  }
  if (new Set(ids).size !== ids.length) throw new Error(`Duplicate stack in "${value}".`);
  return ids as StackId[];
}

function parsePort(value: string): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Invalid --port "${value}".`);
  return port;
}

/** Puts the device in the same state before every run. Runs outside any recorded traffic. */
async function resetDevice(serial: string, scenario: Scenario): Promise<void> {
  await removeAppiumHelpers(serial);
  for (const pkg of scenario.resetPackages) await forceStop(serial, pkg);
}

async function runCell(scenario: Scenario, stackId: StackId, outDir: string, port: number): Promise<CellResult> {
  const cellDir = join(outDir, scenario.name, stackId);
  mkdirSync(cellDir, { recursive: true });
  const stack = collectStackInfo(stackId);
  const startedAt = new Date();
  const result: CellResult = {
    scenario: scenario.name,
    stack,
    runtime: { node: process.version },
    startedAt: startedAt.toISOString(),
    durationMs: 0,
    status: 'fail',
    assertions: [],
    serverLog: 'server.log',
  };

  let server: AppiumServer | undefined;
  try {
    const serial = await singleDeviceSerial();
    result.environment = await environmentFingerprint(serial);
    await resetDevice(serial, scenario);
    server = await startAppium({
      stack: stackId,
      port,
      logFile: join(cellDir, 'server.log'),
      expectedVersion: stack.packages.appium?.[0] ?? '',
    });
    const browser = await remote({
      hostname: '127.0.0.1',
      port,
      path: '/',
      logLevel: 'warn',
      connectionRetryCount: 0,
      // Longer than any install timeout in scenario capabilities, so the server reports first.
      connectionRetryTimeout: 300_000,
      capabilities: { ...scenario.capabilities, 'appium:udid': serial },
    });
    try {
      result.devicePackages = await installedVersions(serial, APPIUM_HELPER_PACKAGES);
      result.assertions = await scenario.run(browser);
    } catch (err) {
      result.error = errorText(err);
    }
    try {
      await browser.deleteSession();
    } catch (err) {
      result.cleanupError = errorText(err);
    }
  } catch (err) {
    result.error = errorText(err);
  } finally {
    if (server) await server.stop();
  }

  result.status = !result.error && result.assertions.length > 0 && result.assertions.every((a) => a.pass) ? 'pass' : 'fail';
  result.durationMs = Date.now() - startedAt.getTime();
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
      const scenario = values.scenario ? SCENARIOS[values.scenario] : undefined;
      if (!scenario) throw new Error(`--scenario must be one of: ${Object.keys(SCENARIOS).join(', ')}.`);
      const stacks = parseStacks(values.stack);
      const port = parsePort(values.port);
      const outDir = values.out ?? join(RUNS_DIR, new Date().toISOString().replace(/[:.]/g, '-'));
      let failed = 0;
      for (const id of stacks) {
        const result = await runCell(scenario, id, outDir, port);
        console.log(`[${id}] ${scenario.name}: ${result.status.toUpperCase()} (${result.durationMs} ms)`);
        for (const a of result.assertions) console.log(`  ${a.pass ? 'ok  ' : 'FAIL'} ${a.name}${a.detail ? ` (${a.detail})` : ''}`);
        if (result.error) console.log(`  error: ${result.error}`);
        if (result.cleanupError) console.log(`  cleanup error: ${result.cleanupError}`);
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
