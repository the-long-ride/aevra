import assert from 'node:assert/strict';
import test from 'node:test';
import { extensionIdFromOrigin, isExtensionId } from '../src/extension-origin.js';

const chromeId = 'abcdefghijklmnopabcdefghijklmnop';
const firefoxId = '0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d';

test('a Chromium origin yields its 32-letter id', () => {
  assert.equal(extensionIdFromOrigin(`chrome-extension://${chromeId}`), chromeId);
});

test('a Firefox origin yields its lowercase UUID', () => {
  assert.equal(extensionIdFromOrigin(`moz-extension://${firefoxId}`), firefoxId);
});

test('anything else names no extension id', () => {
  for (const origin of [
    '',
    'null',
    'https://example.com',
    'moz-extension://evil.com',
    `moz-extension://${firefoxId}/`,
    `moz-extension://${firefoxId}/options.html`,
    `moz-extension://${firefoxId}.x`,
    `moz-extension://${firefoxId}\n`,
    `moz-extension://${firefoxId.toUpperCase()}`,
    `moz-extension://${firefoxId.slice(0, -1)}`,
    `moz-extension://${firefoxId}0`,
    `moz-extension://${chromeId}`,
    `chrome-extension://${firefoxId}`,
    `chrome-extension://${chromeId}/`,
    `chrome-extension://${chromeId}.x`,
    `chrome-extension://${chromeId.slice(1)}`,
    ` chrome-extension://${chromeId}`,
    `MOZ-EXTENSION://${firefoxId}`,
  ]) {
    assert.equal(extensionIdFromOrigin(origin), null, JSON.stringify(origin));
  }
});

test('an extension id is exactly one of the two forms', () => {
  assert.equal(isExtensionId(chromeId), true);
  assert.equal(isExtensionId(firefoxId), true);
  for (const value of [
    '',
    'aevra-browser@the-long-ride.dev',
    `{${firefoxId}}`,
    firefoxId.toUpperCase(),
    `${firefoxId}\n`,
    `${chromeId}a`,
    42,
    null,
    undefined,
  ]) {
    assert.equal(isExtensionId(value), false, String(value));
  }
});
