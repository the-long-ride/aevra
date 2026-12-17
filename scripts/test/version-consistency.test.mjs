import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

test('Core runtime, workspace, lock and extension agree on the release version', () => {
  const { version } = readJson('package.json');
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const lock = readJson('package-lock.json');
  const configuredVersions = {
    'Core runtime': readFileSync('apps/core/src/version.ts', 'utf8').match(
      /AEVRA_VERSION\s*=\s*['"]([^'"]+)['"]/,
    )?.[1],
    'Web workspace': readJson('apps/web-react/package.json').version,
    'Extension manifest': readJson('apps/extension/manifest.json').version,
    'Lockfile version': lock.version,
    'Lockfile Core package': lock.packages[''].version,
    'Lockfile Web workspace': lock.packages['apps/web-react'].version,
  };
  for (const [where, actual] of Object.entries(configuredVersions)) {
    assert.equal(actual, version, where);
  }
});
