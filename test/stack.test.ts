import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { collectStackInfo, pinnedNodeVersion, stackDir, STACK_IDS } from '../src/stack.ts';

for (const id of STACK_IDS) {
  test(`stacks/${id}/stack.json matches its lockfile`, () => {
    const committed = JSON.parse(readFileSync(join(stackDir(id), 'stack.json'), 'utf8'));
    assert.deepEqual(committed, collectStackInfo(id), 'run `npm run stack-info` and commit the result');
  });

  test(`stack ${id} resolves exactly one version of each core package`, () => {
    const { packages } = collectStackInfo(id);
    for (const name of ['appium', 'appium-uiautomator2-driver', 'appium-android-driver', 'appium-uiautomator2-server']) {
      assert.equal(packages[name]?.length, 1, `${name}: ${JSON.stringify(packages[name])}`);
    }
  });
}

// Declared pins only. The Node actually used is enforced at run time: the CLI refuses any Node
// but .nvmrc, and Appium runs under the CLI's own process.execPath (recorded as runtime.node).
test('both stack.json files declare the same pinned Node and client', () => {
  const [a, b] = STACK_IDS.map(collectStackInfo);
  assert.equal(a?.node, pinnedNodeVersion());
  assert.equal(a?.node, b?.node);
  assert.deepEqual(a?.client, b?.client);
});

test('stacks differ in server and driver versions', () => {
  const [a, b] = STACK_IDS.map(collectStackInfo);
  assert.notDeepEqual(a?.packages.appium, b?.packages.appium);
  assert.notDeepEqual(a?.packages['appium-uiautomator2-driver'], b?.packages['appium-uiautomator2-driver']);
});
