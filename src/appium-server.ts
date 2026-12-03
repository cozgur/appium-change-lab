import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { join } from 'node:path';
import { stackDir, type StackId } from './stack.ts';

export interface AppiumServer {
  url: string;
  stop(): Promise<void>;
}

export interface StartOptions {
  stack: StackId;
  port: number;
  logFile: string;
  startupTimeoutMs?: number;
}

/**
 * Starts the stack's own Appium binary with APPIUM_HOME pointing at the stack directory.
 * Both stacks get the same server args. The log level is set explicitly because the
 * Appium 4 default changed from debug to info (see docs/facts.md).
 */
export async function startAppium(opts: StartOptions): Promise<AppiumServer> {
  const home = stackDir(opts.stack);
  const bin = join(home, 'node_modules', '.bin', 'appium');
  const args = ['server', '--port', String(opts.port), '--log-level', 'debug', '--log-timestamp', '--log-no-colors'];
  const log = createWriteStream(opts.logFile);
  const child = spawn(bin, args, {
    env: { ...process.env, APPIUM_HOME: home },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.pipe(log);
  child.stderr.pipe(log);

  const url = `http://127.0.0.1:${opts.port}`;
  try {
    await waitForStatus(url, child, opts.startupTimeoutMs ?? 60_000);
  } catch (err) {
    await stopChild(child);
    log.end();
    throw err;
  }
  return {
    url,
    stop: async () => {
      await stopChild(child);
      await new Promise<void>((resolve) => log.end(resolve));
    },
  };
}

async function waitForStatus(url: string, child: ChildProcess, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Appium exited during startup with code ${child.exitCode}; see the server log.`);
    }
    try {
      const res = await fetch(`${url}/status`);
      if (res.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Appium did not answer /status within ${timeoutMs} ms.`);
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
  await exited;
  clearTimeout(timer);
}
