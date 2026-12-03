import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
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
  buildFingerprint: string;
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

/** Image flavour inferred from build props; google_apis images carry the gphone product name. */
function imageFlavour(productName: string, buildTags: string): string {
  if (productName.includes('gphone') && productName.includes('playstore')) return 'google_apis_playstore';
  if (productName.includes('gphone')) return 'google_apis';
  return `unknown(${productName};${buildTags})`;
}

export async function environmentFingerprint(serial: string): Promise<EnvironmentFingerprint> {
  const prop = (name: string) => adb(['shell', 'getprop', name], serial);
  const [abi, apiLevel, androidRelease, buildFingerprint, productName, buildTags] = await Promise.all([
    prop('ro.product.cpu.abi'),
    prop('ro.build.version.sdk'),
    prop('ro.build.version.release'),
    prop('ro.build.fingerprint'),
    prop('ro.product.name'),
    prop('ro.build.tags'),
  ]);
  return {
    abi,
    apiLevel,
    androidRelease,
    systemImage: `android-${apiLevel};${imageFlavour(productName, buildTags)};${abi}`,
    buildFingerprint,
    serial,
  };
}
