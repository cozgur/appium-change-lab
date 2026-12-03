import type { RawScenario } from './types.ts';

/**
 * Raw New Session request with `firstMatch: []`. Both stacks must reject it (facts.md M1:
 * Appium 3.9.1 answers 500 / session not created, Appium 4.0.2 answers 400 / invalid
 * argument). The scenario asserts the rejection only, so it passes on both stacks and the
 * diff surfaces the changed error as a behaviour change.
 */
export const firstMatchEmpty: RawScenario = {
  kind: 'raw',
  name: 'firstmatch-empty',
  description: 'New Session with firstMatch: [] must be rejected with a W3C error.',
  resetPackages: [],
  async run(client) {
    const body = JSON.stringify({
      capabilities: {
        alwaysMatch: { platformName: 'Android', 'appium:automationName': 'UiAutomator2', 'appium:udid': client.udid },
        firstMatch: [],
      },
    });
    const res = await client.request('POST', '/session', body, { 'Content-Type': 'application/json; charset=utf-8' });
    const value = (res.json as { value?: { error?: unknown; sessionId?: unknown } } | undefined)?.value;
    if (typeof value?.sessionId === 'string') {
      // Not expected; never leave a session behind if a stack accepted it.
      await client.request('DELETE', `/session/${value.sessionId}`);
    }
    return [
      { name: 'session is rejected with an HTTP error status', pass: res.status >= 400, detail: String(res.status) },
      { name: 'response carries a W3C error code', pass: typeof value?.error === 'string', detail: String(value?.error) },
      { name: 'no session id is returned', pass: value?.sessionId === undefined },
    ];
  },
};
