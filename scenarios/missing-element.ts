import type { SessionScenario } from './types.ts';
import { settingsSmoke } from './settings-smoke.ts';

/**
 * Expected-failure scenario: asserts an element that does not exist, so the failure
 * evidence path (screenshot, page source, server log) runs on every stack.
 * One findElements call, no polling, so the trace stays deterministic.
 */
export const missingElement: SessionScenario = {
  kind: 'session',
  name: 'missing-element',
  description: 'Settings is open but an element that does not exist is asserted (must fail).',
  resetPackages: settingsSmoke.resetPackages,
  capabilities: settingsSmoke.capabilities,
  async run(browser) {
    const found = await browser.$$('android=new UiSelector().text("acl-no-such-element")').length;
    return [{ name: 'element "acl-no-such-element" exists', pass: found > 0, detail: `${found} found` }];
  },
};
