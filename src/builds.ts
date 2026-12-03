/**
 * App builds for the matrix's build axis. A build without an APK means the scenario drives
 * an app already on the device (the system Settings app), so "old" and "new" are the same
 * app. That is the CP2 end-to-end setup; demo-app builds arrive in CP3.
 */
export interface Build {
  name: string;
  description: string;
  /** Absolute APK path, passed as appium:app to session scenarios; omitted for preinstalled apps. */
  apk?: string;
}

export const BUILDS: Record<string, Build> = {
  'system-settings': {
    name: 'system-settings',
    description: 'The preinstalled Android Settings app (no APK installed by the lab).',
  },
};

export function getBuild(name: string): Build {
  const b = BUILDS[name];
  if (!b) throw new Error(`Unknown build "${name}". Known: ${Object.keys(BUILDS).join(', ')}.`);
  return b;
}
