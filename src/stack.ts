import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './paths.ts';

export const STACK_IDS = ['a', 'b'] as const;
export type StackId = (typeof STACK_IDS)[number];

/** Packages whose resolved versions define a stack's behaviour. */
const TRACKED_PACKAGES = [
  'appium',
  'appium-uiautomator2-driver',
  'appium-android-driver',
  'appium-uiautomator2-server',
  'io.appium.settings',
  'appium-adb',
  'appium-chromedriver',
] as const;

export interface StackInfo {
  id: StackId;
  appiumHome: string;
  node: string;
  client: Record<string, string>;
  /** Package name -> every resolved version in the stack's lockfile (sorted). */
  packages: Record<string, string[]>;
  lockfileSha256: string;
}

export function isStackId(value: string): value is StackId {
  return (STACK_IDS as readonly string[]).includes(value);
}

export function stackDir(id: StackId): string {
  return join(REPO_ROOT, 'stacks', id);
}

export function pinnedNodeVersion(): string {
  return readFileSync(join(REPO_ROOT, '.nvmrc'), 'utf8').trim();
}

/** Refuse to run on any Node other than the pinned one; Node must not co-vary. */
export function assertPinnedNode(): void {
  const pinned = pinnedNodeVersion();
  if (process.version !== `v${pinned}`) {
    throw new Error(`Node ${process.version} is running, but .nvmrc pins ${pinned}.`);
  }
}

interface Lockfile {
  packages: Record<string, { version?: string }>;
}

function resolvedVersions(lock: Lockfile, name: string): string[] {
  const versions = new Set<string>();
  for (const [path, entry] of Object.entries(lock.packages)) {
    if ((path === `node_modules/${name}` || path.endsWith(`/node_modules/${name}`)) && entry.version) {
      versions.add(entry.version);
    }
  }
  return [...versions].sort();
}

export function collectStackInfo(id: StackId): StackInfo {
  const lockText = readFileSync(join(stackDir(id), 'package-lock.json'), 'utf8');
  const lock = JSON.parse(lockText) as Lockfile;
  const rootLock = JSON.parse(readFileSync(join(REPO_ROOT, 'package-lock.json'), 'utf8')) as Lockfile;

  const packages: Record<string, string[]> = {};
  for (const name of TRACKED_PACKAGES) {
    packages[name] = resolvedVersions(lock, name);
  }
  return {
    id,
    appiumHome: `stacks/${id}`,
    node: pinnedNodeVersion(),
    client: { webdriverio: resolvedVersions(rootLock, 'webdriverio').join(',') },
    packages,
    lockfileSha256: createHash('sha256').update(lockText).digest('hex'),
  };
}

export function writeStackInfo(id: StackId): StackInfo {
  const info = collectStackInfo(id);
  writeFileSync(join(stackDir(id), 'stack.json'), `${JSON.stringify(info, null, 2)}\n`);
  return info;
}
