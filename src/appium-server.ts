import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { stackDir, type StackId } from './stack.ts';

export interface AppiumServer {
  url: string;
  /** host:port the server listens on, as clients address it. */
  endpoint: string;
  stop(): Promise<void>;
}

export interface StartOptions {
  stack: StackId;
  port: number;
  logFile: string;
  /** The server must report exactly this version on /status, or startup fails. */
  expectedVersion: string;
  startupTimeoutMs?: number;
}

const HOST = '127.0.0.1';

function portInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect(port, HOST);
    s.once('connect', () => {
      s.destroy();
      resolve(true);
    });
    s.once('error', () => resolve(false));
  });
}

/**
 * Starts the stack's own Appium with APPIUM_HOME pointing at the stack directory.
 * - It runs under process.execPath, the pinned Node that runs this CLI, not whatever
 *   `node` is on PATH (the appium bin uses `#!/usr/bin/env node`).
 * - Both stacks get identical server args. The log level is explicit because the
 *   Appium 4 default changed from debug to info (docs/facts.md).
 * - Startup succeeds only if /status reports the expected version, so a foreign
 *   server on the port, or a stale node_modules, cannot stand in for the stack.
 */
export async function startAppium(opts: StartOptions): Promise<AppiumServer> {
  if (await portInUse(opts.port)) {
    throw new Error(`Port ${opts.port} is already in use; refusing to start Appium for stack ${opts.stack}.`);
  }
  const home = stackDir(opts.stack);
  const entry = join(home, 'node_modules', 'appium', 'index.js');
  const args = ['server', '--address', HOST, '--port', String(opts.port), '--log-level', 'debug', '--log-timestamp', '--log-no-colors'];
  const log = createWriteStream(opts.logFile);
  const child = spawn(process.execPath, [entry, ...args], {
    env: { ...process.env, APPIUM_HOME: home },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  // Both pipes feed one file, so neither may end it; it is ended after the child's streams close.
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });

  let spawnError: Error | undefined;
  child.once('error', (err) => {
    spawnError = err;
  });
  // 'close' fires after exit (by code or signal, or failed spawn) and after stdio has drained.
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
  let isClosed = false;
  void closed.then(() => {
    isClosed = true;
  });

  const stop = async () => {
    if (!isClosed) {
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
      await closed;
      clearTimeout(timer);
    }
    await new Promise<void>((resolve) => log.end(resolve));
  };

  const url = `http://${HOST}:${opts.port}`;
  try {
    await waitForStatus(url, opts, () => spawnError ?? (isClosed ? new Error(describeExit(child)) : undefined));
  } catch (err) {
    await stop();
    throw err;
  }
  return { url, endpoint: `${HOST}:${opts.port}`, stop };
}

function describeExit(child: { exitCode: number | null; signalCode: NodeJS.Signals | null }): string {
  return `Appium exited during startup (code ${child.exitCode}, signal ${child.signalCode}); see the server log.`;
}

async function waitForStatus(url: string, opts: StartOptions, failure: () => Error | undefined): Promise<void> {
  const timeoutMs = opts.startupTimeoutMs ?? 60_000;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const err = failure();
    if (err) throw err;
    try {
      const res = await fetch(`${url}/status`);
      if (res.ok) {
        const body = (await res.json()) as { value?: { build?: { version?: string } } };
        const version = body.value?.build?.version;
        if (version !== opts.expectedVersion) {
          throw new Error(`Server on ${url} reports Appium ${version}, expected ${opts.expectedVersion} for stack ${opts.stack}.`);
        }
        return;
      }
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('Server on ')) throw e;
      // Not listening yet.
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Appium did not answer /status within ${timeoutMs} ms.`);
}
