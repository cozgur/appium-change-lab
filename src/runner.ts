import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { remote } from 'webdriverio';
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
import { normalizeTrace, parseTrace, serializeNormalized } from './normalize/normalize.ts';
import { startRecordingProxy, type RecordingProxy } from './proxy/recording-proxy.ts';
import { collectStackInfo, stackDir, type StackId, type StackInfo } from './stack.ts';
import { TRACE_VERSION } from './trace/types.ts';

export type RunMode = 'proxy' | 'direct';

export interface RunFiles {
  serverLog: string;
  trace?: string;
  normalizedTrace?: string;
  screenshot?: string;
  source?: string;
}

export interface RunResult {
  scenario: string;
  stack: StackInfo;
  mode: RunMode;
  traceVersion?: number;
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
  /** Failure while ending the session; kept apart so it never hides `error`. */
  cleanupError?: string;
  /** Failure while capturing failure evidence. */
  captureError?: string;
  /** Paths relative to the run directory. */
  files: RunFiles;
}

function errorText(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}

/** Puts the device in the same state before every run. Runs outside any recorded traffic. */
async function resetDevice(serial: string, scenario: Scenario): Promise<void> {
  await removeAppiumHelpers(serial);
  for (const pkg of scenario.resetPackages) await forceStop(serial, pkg);
}

/**
 * Captures evidence by talking to the server directly, never through the proxy, so the
 * recorded trace contains only the scenario's own traffic.
 */
async function captureEvidence(server: AppiumServer, sessionId: string, runDir: string, files: RunFiles): Promise<void> {
  const get = async (path: string): Promise<string> => {
    const res = await fetch(`${server.url}/session/${sessionId}/${path}`);
    const body = (await res.json()) as { value?: unknown };
    if (!res.ok || typeof body.value !== 'string') throw new Error(`GET ${path} -> HTTP ${res.status}`);
    return body.value;
  };
  const errors: string[] = [];
  try {
    writeFileSync(join(runDir, 'screenshot.png'), Buffer.from(await get('screenshot'), 'base64'));
    files.screenshot = 'screenshot.png';
  } catch (err) {
    errors.push(`screenshot: ${errorText(err)}`);
  }
  try {
    writeFileSync(join(runDir, 'source.xml'), await get('source'));
    files.source = 'source.xml';
  } catch (err) {
    errors.push(`source: ${errorText(err)}`);
  }
  if (errors.length) throw new Error(errors.join('; '));
}

export interface RunOptions {
  scenario: Scenario;
  stackId: StackId;
  runDir: string;
  port: number;
  mode: RunMode;
}

export async function runOnce(opts: RunOptions): Promise<RunResult> {
  const { scenario, stackId, runDir, port, mode } = opts;
  mkdirSync(runDir, { recursive: true });
  const stack = collectStackInfo(stackId);
  const startedAt = new Date();
  const files: RunFiles = { serverLog: 'server.log' };
  const result: RunResult = {
    scenario: scenario.name,
    stack,
    mode,
    runtime: { node: process.version },
    startedAt: startedAt.toISOString(),
    durationMs: 0,
    status: 'fail',
    assertions: [],
    files,
  };

  let server: AppiumServer | undefined;
  let proxy: RecordingProxy | undefined;
  try {
    const serial = await singleDeviceSerial();
    result.environment = await environmentFingerprint(serial);
    await resetDevice(serial, scenario);
    server = await startAppium({
      stack: stackId,
      port,
      logFile: join(runDir, 'server.log'),
      expectedVersion: stack.packages.appium?.[0] ?? '',
    });

    let target = { hostname: '127.0.0.1', port };
    if (mode === 'proxy') {
      files.trace = 'trace.jsonl';
      result.traceVersion = TRACE_VERSION;
      const [serverHost = '127.0.0.1', serverPort = String(port)] = server.endpoint.split(':');
      // The trace embeds stack.json verbatim (it is kept in sync with the lockfile by a unit test).
      const stackJson = JSON.parse(readFileSync(join(stackDir(stackId), 'stack.json'), 'utf8')) as StackInfo;
      proxy = await startRecordingProxy({
        upstream: { host: serverHost, port: Number(serverPort) },
        traceFile: join(runDir, files.trace),
        header: {
          type: 'header',
          traceVersion: TRACE_VERSION,
          scenario: scenario.name,
          stack: stackJson,
          environment: result.environment,
          endpoints: { server: server.endpoint },
        },
      });
      target = { hostname: proxy.host, port: proxy.port };
    }

    const browser = await remote({
      ...target,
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
    if (result.error || !result.assertions.every((a) => a.pass)) {
      try {
        await captureEvidence(server, browser.sessionId, runDir, files);
      } catch (err) {
        result.captureError = errorText(err);
      }
    }
    try {
      await browser.deleteSession();
    } catch (err) {
      result.cleanupError = errorText(err);
    }
  } catch (err) {
    result.error = errorText(err);
  } finally {
    if (proxy) await proxy.close();
    if (server) await server.stop();
  }

  if (files.trace) {
    const raw = parseTrace(readFileSync(join(runDir, files.trace), 'utf8'));
    files.normalizedTrace = 'trace.normalized.jsonl';
    writeFileSync(join(runDir, files.normalizedTrace), serializeNormalized(normalizeTrace(raw)));
  }

  result.status = !result.error && result.assertions.length > 0 && result.assertions.every((a) => a.pass) ? 'pass' : 'fail';
  result.durationMs = Date.now() - startedAt.getTime();
  writeFileSync(join(runDir, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}
