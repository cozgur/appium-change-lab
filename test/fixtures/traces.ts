import type { NormalizedBody, NormalizedExchange, NormalizedLine } from '../../src/normalize/normalize.ts';
import type { TraceHeader } from '../../src/trace/types.ts';

/** Builders for synthetic normalized traces used by diff and verdict tests. */

export function header(stack: 'a' | 'b', env: Partial<TraceHeader['environment']> = {}): TraceHeader {
  return {
    type: 'header',
    traceVersion: 1,
    scenario: 'synthetic',
    stack: {
      id: stack,
      appiumHome: `stacks/${stack}`,
      node: '24.22.2',
      client: { webdriverio: '10.2.0' },
      packages: { appium: [stack === 'a' ? '3.9.1' : '4.0.2'] },
      lockfileSha256: stack,
    },
    environment: {
      abi: 'x86_64',
      apiLevel: '34',
      androidRelease: '14',
      systemImage: 'android-34;google_apis;x86_64',
      systemImageRevision: '14',
      buildFingerprint: 'fp',
      buildType: 'userdebug',
      buildTags: 'dev-keys',
      hasPlayStore: true,
      serial: 'emulator-5554',
      ...env,
    },
    endpoints: { proxy: '<proxy>', server: '<server>' },
  };
}

/** A JSON body from a value, or verbatim text when a string is given. */
export function body(v: unknown): NormalizedBody {
  return typeof v === 'string' ? { encoding: 'utf8', text: v, json: isJson(v) } : { encoding: 'utf8', text: JSON.stringify(v), json: true };
}

function isJson(s: string): boolean {
  try {
    JSON.parse(s);
    return s !== '';
  } catch {
    return false;
  }
}

export function x(seq: number, method: string, path: string, status: number, response: unknown, request: unknown = {}): NormalizedExchange {
  return {
    type: 'exchange',
    seq,
    method,
    path,
    requestHeaders: { 'content-type': ['application/json'] },
    request: body(request),
    status,
    response: body(response),
  };
}

/** A settings-smoke-like trace. */
export function smoke(stack: 'a' | 'b', tweak: (ex: NormalizedExchange[]) => void = () => {}): NormalizedLine[] {
  const ex = [
    x(1, 'POST', '/session', 200, { value: { sessionId: '<session>', capabilities: { platformName: 'Android', newCommandTimeout: 120 } } }, { capabilities: {} }),
    x(2, 'POST', '/session/<session>/execute/sync', 200, { value: 'com.android.settings' }, { script: 'mobile: getCurrentPackage', args: [] }),
    x(3, 'POST', '/session/<session>/elements', 200, { value: [{ 'element-6066-11e4-a52e-4f735466cecf': '<el:1>' }] }, { using: '-android uiautomator', value: 'x' }),
    x(4, 'GET', '/session/<session>/element/<el:1>/displayed', 200, { value: true }),
    x(5, 'DELETE', '/session/<session>', 200, { value: null }),
  ];
  tweak(ex);
  return [header(stack), ...ex];
}

export function error(error: string, message: string): unknown {
  return { value: { error, message, stacktrace: '<stacktrace>' } };
}
