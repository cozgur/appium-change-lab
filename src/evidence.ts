import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface EvidenceFiles {
  screenshot?: string;
  source?: string;
}

/**
 * Captures a screenshot and the page source by talking to the Appium server directly,
 * never through the proxy, so the recorded trace contains only the scenario's traffic.
 * Each artifact is attempted independently; failures are returned, not thrown.
 */
export async function captureEvidence(
  serverUrl: string,
  sessionId: string,
  runDir: string,
): Promise<{ files: EvidenceFiles; errors: string[] }> {
  const get = async (path: string): Promise<string> => {
    const res = await fetch(`${serverUrl}/session/${sessionId}/${path}`);
    const text = await res.text();
    let value: unknown;
    try {
      value = (JSON.parse(text) as { value?: unknown }).value;
    } catch {
      throw new Error(`GET ${path} -> HTTP ${res.status}, non-JSON body`);
    }
    if (!res.ok || typeof value !== 'string' || value === '') throw new Error(`GET ${path} -> HTTP ${res.status}`);
    return value;
  };
  const files: EvidenceFiles = {};
  const errors: string[] = [];
  try {
    writeFileSync(join(runDir, 'screenshot.png'), Buffer.from(await get('screenshot'), 'base64'));
    files.screenshot = 'screenshot.png';
  } catch (err) {
    errors.push(`screenshot: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    writeFileSync(join(runDir, 'source.xml'), await get('source'));
    files.source = 'source.xml';
  } catch (err) {
    errors.push(`source: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { files, errors };
}

export interface EvidenceCheck {
  run: string;
  ok: boolean;
  problems: string[];
}

function nonEmptyFile(path: string): boolean {
  return existsSync(path) && statSync(path).size > 0;
}

/**
 * For an expected-failure scenario: every run must have failed on an assertion (not an
 * error), and its screenshot, page source and server log must exist and be non-empty.
 * Layout: <dir>/<scenario>/<stack>/<run>/result.json
 */
export function checkFailureEvidence(dir: string, scenario: string, stacks: readonly string[]): EvidenceCheck[] {
  const checks: EvidenceCheck[] = [];
  for (const stack of stacks) {
    const stackDir = join(dir, scenario, stack);
    const runs = existsSync(stackDir) ? readdirSync(stackDir).filter((r) => existsSync(join(stackDir, r, 'result.json'))) : [];
    if (runs.length === 0) {
      checks.push({ run: `${scenario}/${stack}`, ok: false, problems: ['no runs found'] });
      continue;
    }
    for (const run of runs.sort()) {
      const runDir = join(stackDir, run);
      const r = JSON.parse(readFileSync(join(runDir, 'result.json'), 'utf8')) as {
        status: string;
        error?: string;
        assertions: { pass: boolean }[];
        files: { serverLog?: string; screenshot?: string; source?: string };
      };
      const problems: string[] = [];
      if (r.status !== 'fail') problems.push(`status is ${r.status}, expected fail`);
      if (r.error) problems.push(`run errored instead of failing an assertion: ${r.error}`);
      if (!r.assertions.some((a) => !a.pass)) problems.push('no failed assertion');
      for (const key of ['screenshot', 'source', 'serverLog'] as const) {
        const file = r.files[key];
        if (!file) problems.push(`${key} not referenced in result.json`);
        else if (!nonEmptyFile(join(runDir, file))) problems.push(`${key} file ${file} missing or empty`);
      }
      checks.push({ run: `${scenario}/${stack}/${run}`, ok: problems.length === 0, problems });
    }
  }
  return checks;
}
