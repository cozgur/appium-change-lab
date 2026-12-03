import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Identifies the device environment; traces from different fingerprints are never compared. */
export interface EnvironmentFingerprint {
  abi: string;
  apiLevel: string;
  androidRelease: string;
  /** Derived from build props, e.g. "android-34;google_apis;x86_64". */
  systemImage: string;
  /**
   * Pkg.Revision of that system image in the host SDK (the device cannot report it).
   * Valid because the emulator runs on the same host as the CLI; "unknown" otherwise.
   */
  systemImageRevision: string;
  buildFingerprint: string;
  buildType: string;
  buildTags: string;
  /** Whether com.android.vending is installed (recorded only; google_apis images have it too). */
  hasPlayStore: boolean;
  serial: string;
}

export function androidHome(): string {
  const home = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
  if (!home || !existsSync(home)) {
    throw new Error(`ANDROID_HOME is not set to an existing directory (got "${home ?? ''}").`);
  }
  return home;
}

function adbPath(): string {
  return join(androidHome(), 'platform-tools', 'adb');
}

async function adb(args: string[], serial?: string): Promise<string> {
  const fullArgs = serial ? ['-s', serial, ...args] : args;
  const { stdout } = await run(adbPath(), fullArgs, { timeout: 60_000 });
  return stdout.trim();
}

/** Returns the single attached device; ambiguity is an error so runs stay reproducible. */
export async function singleDeviceSerial(): Promise<string> {
  const lines = (await adb(['devices'])).split('\n').slice(1);
  const ready = lines.map((l) => l.split('\t')).filter((p) => p[1] === 'device').map((p) => p[0] ?? '');
  if (ready.length !== 1) {
    throw new Error(`Expected exactly one ready device, found ${ready.length}.`);
  }
  return ready[0] as string;
}

/**
 * Image flavour. google_apis and playstore images share the sdk_gphone product name, and
 * API 34 google_apis images also ship com.android.vending (seen in CI), so Play Store
 * presence does not separate them. Playstore images are user/release-keys builds;
 * google_apis images are userdebug/dev-keys.
 */
function imageFlavour(productName: string, buildType: string, buildTags: string): string {
  if (!productName.includes('gphone')) return `unknown(${productName})`;
  if (buildType === 'user' && buildTags === 'release-keys') return 'google_apis_playstore';
  if (buildType === 'userdebug' && buildTags === 'dev-keys') return 'google_apis';
  return `unknown(${productName};${buildType};${buildTags})`;
}

async function packageInstalled(serial: string, pkg: string): Promise<boolean> {
  return (await adb(['shell', 'pm', 'list', 'packages', pkg], serial)).split('\n').some((l) => l.trim() === `package:${pkg}`);
}

/** Reads Pkg.Revision of an installed SDK system image, e.g. "14". */
export function systemImageRevision(sdkRoot: string, apiLevel: string, flavour: string, abi: string): string {
  const file = join(sdkRoot, 'system-images', `android-${apiLevel}`, flavour, abi, 'source.properties');
  if (!existsSync(file)) return 'unknown';
  return /^Pkg\.Revision=(.+)$/m.exec(readFileSync(file, 'utf8'))?.[1]?.trim() ?? 'unknown';
}

export async function environmentFingerprint(serial: string): Promise<EnvironmentFingerprint> {
  const prop = (name: string) => adb(['shell', 'getprop', name], serial);
  const [abi, apiLevel, androidRelease, buildFingerprint, productName, buildType, buildTags, hasPlayStore] = await Promise.all([
    prop('ro.product.cpu.abi'),
    prop('ro.build.version.sdk'),
    prop('ro.build.version.release'),
    prop('ro.build.fingerprint'),
    prop('ro.product.name'),
    prop('ro.build.type'),
    prop('ro.build.tags'),
    packageInstalled(serial, 'com.android.vending'),
  ]);
  const flavour = imageFlavour(productName, buildType, buildTags);
  return {
    abi,
    apiLevel,
    androidRelease,
    systemImage: `android-${apiLevel};${flavour};${abi}`,
    systemImageRevision: systemImageRevision(androidHome(), apiLevel, flavour, abi),
    buildFingerprint,
    buildType,
    buildTags,
    hasPlayStore,
    serial,
  };
}

/**
 * Device-side helper apps installed by the driver. Each stack ships its own versions, and
 * the driver upgrades but never downgrades them, so they are removed before every run.
 * Otherwise a run's setup path and helper versions depend on which stack ran before.
 */
export const APPIUM_HELPER_PACKAGES = [
  'io.appium.settings',
  'io.appium.uiautomator2.server',
  'io.appium.uiautomator2.server.test',
] as const;

export async function removeAppiumHelpers(serial: string): Promise<void> {
  for (const pkg of APPIUM_HELPER_PACKAGES) {
    if (await packageInstalled(serial, pkg)) await adb(['uninstall', pkg], serial);
  }
}

export async function forceStop(serial: string, pkg: string): Promise<void> {
  await adb(['shell', 'am', 'force-stop', pkg], serial);
}

/**
 * Installed version per package: versionName, or "code:<versionCode>" when the package has no
 * versionName (the uiautomator2 test APK reports versionName=null), or null when not installed.
 */
export async function installedVersions(serial: string, pkgs: readonly string[]): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  for (const pkg of pkgs) {
    if (!(await packageInstalled(serial, pkg))) {
      out[pkg] = null;
      continue;
    }
    const dump = await adb(['shell', 'dumpsys', 'package', pkg], serial);
    const name = /versionName=(\S+)/.exec(dump)?.[1];
    const code = /versionCode=(\d+)/.exec(dump)?.[1];
    out[pkg] = name && name !== 'null' ? name : code ? `code:${code}` : null;
  }
  return out;
}
