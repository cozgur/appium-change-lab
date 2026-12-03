import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { remote } from 'webdriverio';
import type { Assertion, RawClient, Scenario, SessionScenario } from '../scenarios/types.ts';
import type { Build } from './builds.ts';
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
import { captureEvidence } from './evidence.ts';
import { normalizeTrace, parseTrace, serializeNormalized } from './normalize/normalize.ts';
import { startRecordingProxy, type RecordingProxy } from './proxy/recording-proxy.ts';
import { collectStackInfo, stackDir, type StackId, type StackInfo } from './stack.ts';
import { TRACE_VERSION } from './trace/types.ts';

export type RunMode = 'proxy' | 'direct';

export interface RunFiles {
  /** Set only when the server wrote a non-empty log. */
  serverLog?: string;
  trace?: string;
  normalizedTrace?: string;
  screenshot?: string;
  source?: string;
}

export interface RunResult {
  scenario: string;
  build?: string;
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
  /** Failure while normalizing the raw trace; the raw trace is kept. */
  normalizeError?: string;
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

export interface RunOptions {
  scenario: Scenario;
  stackId: StackId;
  runDir: string;
  port: number;
  mode: RunMode;
  /** App build for session scenarios; its APK, if any, is passed as appium:app. */
  build?: Build;
}

function rawClient(baseUrl: string, udid: string): RawClient {
  return {
    udid,
    async request(method, path, body, headers = {}) {
      const res = await fetch(`${baseUrl}${path}`, { method, headers, ...(body !== undefined ? { body } : {}) });
      const text = await res.text();
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
      return { status: res.status, text, json };
    },
  };
}

async function runSessionScenario(
  scenario: SessionScenario,
  target: { hostname: string; port: number },
  serial: string,
  build: Build | undefined,
  server: AppiumServer,
  runDir: string,
  result: RunResult,
): Promise<void> {
  const browser = await remote({
    ...target,
    path: '/',
    logLevel: 'warn',
    connectionRetryCount: 0,
    // Longer than any install timeout in scenario capabilities, so the server reports first.
    connectionRetryTimeout: 300_000,
    capabilities: { ...scenario.capabilities, 'appium:udid': serial, ...(build?.apk ? { 'appium:app': build.apk } : {}) },
  });
  try {
    result.devicePackages = await installedVersions(serial, APPIUM_HELPER_PACKAGES);
    result.assertions = await scenario.run(browser);
  } catch (err) {
    result.error = errorText(err);
  }
  if (result.error || !result.assertions.every((a) => a.pass)) {
    const evidence = await captureEvidence(server.url, browser.sessionId, runDir);
    Object.assign(result.files, evidence.files);
    if (evidence.errors.length) result.captureError = evidence.errors.join('; ');
  }
  try {
    await browser.deleteSession();
  } catch (err) {
    result.cleanupError = errorText(err);
  }
}

export async function runOnce(opts: RunOptions): Promise<RunResult> {
  const { scenario, stackId, runDir, port, mode, build } = opts;
  mkdirSync(runDir, { recursive: true });
  const stack = collectStackInfo(stackId);
  const startedAt = new Date();
  const files: RunFiles = {};
  const result: RunResult = {
    scenario: scenario.name,
    ...(build ? { build: build.name } : {}),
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
      const [serverHost = '127.0.0.1', serverPort = String(port)] = server.endpoint.split(':');
      // The trace embeds stack.json verbatim (it is kept in sync with the lockfile by a unit test).
      const stackJson = JSON.parse(readFileSync(join(stackDir(stackId), 'stack.json'), 'utf8')) as StackInfo;
      proxy = await startRecordingProxy({
        upstream: { host: serverHost, port: Number(serverPort) },
        traceFile: join(runDir, 'trace.jsonl'),
        header: {
          type: 'header',
          traceVersion: TRACE_VERSION,
          scenario: scenario.name,
          stack: stackJson,
          environment: result.environment,
          endpoints: { server: server.endpoint },
        },
      });
      files.trace = 'trace.jsonl';
      result.traceVersion = TRACE_VERSION;
      target = { hostname: proxy.host, port: proxy.port };
    }

    if (scenario.kind === 'raw') {
      try {
        result.assertions = await scenario.run(rawClient(`http://${target.hostname}:${target.port}`, serial));
      } catch (err) {
        result.error = errorText(err);
      }
    } else {
      await runSessionScenario(scenario, target, serial, build, server, runDir, result);
    }
  } catch (err) {
    result.error = errorText(err);
  } finally {
    if (proxy) await proxy.close();
    if (server) await server.stop();
  }

  const logPath = join(runDir, 'server.log');
  if (existsSync(logPath) && statSync(logPath).size > 0) files.serverLog = 'server.log';
  if (files.trace) {
    try {
      const raw = parseTrace(readFileSync(join(runDir, files.trace), 'utf8'));
      writeFileSync(join(runDir, 'trace.normalized.jsonl'), serializeNormalized(normalizeTrace(raw)));
      files.normalizedTrace = 'trace.normalized.jsonl';
    } catch (err) {
      result.normalizeError = errorText(err);
    }
  }

  result.status = !result.error && result.assertions.length > 0 && result.assertions.every((a) => a.pass) ? 'pass' : 'fail';
  result.durationMs = Date.now() - startedAt.getTime();
  writeFileSync(join(runDir, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}
