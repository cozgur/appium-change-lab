import type { Assertion, SessionScenario } from './types.ts';

const SETTINGS_PACKAGE = 'com.android.settings';

/**
 * CP0 smoke scenario on the system Settings app, so no demo app is needed yet.
 * It opens a session, checks the foreground package, finds one stable home-screen
 * entry and reads the page source.
 */
export const settingsSmoke: SessionScenario = {
  kind: 'session',
  name: 'settings-smoke',
  description: 'Launch Settings, verify the foreground package and a home-screen entry.',
  resetPackages: [SETTINGS_PACKAGE],
  capabilities: {
    platformName: 'Android',
    'appium:automationName': 'UiAutomator2',
    'appium:appPackage': SETTINGS_PACKAGE,
    'appium:appActivity': '.Settings',
    // Settings redirects to its homepage activity; accept whichever activity it lands on.
    'appium:appWaitActivity': '*',
    'appium:noReset': true,
    // Settings is already running in the background after boot; with noReset the driver
    // would skip launching it (seen in the first CI run), so force a restart.
    'appium:forceAppLaunch': true,
    'appium:newCommandTimeout': 120,
    // First-time server APK install is slow on CI emulators.
    'appium:uiautomator2ServerInstallTimeout': 180_000,
    'appium:adbExecTimeout': 120_000,
  },
  async run(browser) {
    const assertions: Assertion[] = [];

    const currentPackage = await browser.execute('mobile: getCurrentPackage');
    assertions.push({
      name: 'foreground package is Settings',
      pass: currentPackage === SETTINGS_PACKAGE,
      detail: String(currentPackage),
    });

    // Server-side implicit wait: one findElements exchange however long rendering takes, so the
    // trace does not depend on timing (client-side polling would add a variable number of finds).
    await browser.setTimeout({ implicit: 15_000 });
    const entries = await browser.$$('android=new UiSelector().text("Network & internet")');
    const entryShown = entries.length > 0 && (await entries[0]!.isDisplayed());
    assertions.push({ name: 'home screen shows "Network & internet"', pass: entryShown, detail: `${entries.length} found` });

    const source = await browser.getPageSource();
    assertions.push({
      name: 'page source belongs to Settings',
      pass: source.includes(`package="${SETTINGS_PACKAGE}"`),
      detail: `${source.length} chars`,
    });

    return assertions;
  },
};
