import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { systemImageRevision } from '../src/device.ts';

test('systemImageRevision reads Pkg.Revision from the host SDK image', () => {
  const sdk = mkdtempSync(join(tmpdir(), 'acl-sdk-'));
  const dir = join(sdk, 'system-images', 'android-34', 'google_apis', 'x86_64');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'source.properties'), 'Pkg.Desc=System Image x86_64 with Google APIs.\nPkg.Revision=14\nAndroidVersion.ApiLevel=34\n');
  assert.equal(systemImageRevision(sdk, '34', 'google_apis', 'x86_64'), '14');
  assert.equal(systemImageRevision(sdk, '34', 'google_apis', 'arm64-v8a'), 'unknown');
});
