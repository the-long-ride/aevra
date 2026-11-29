import { afterEach, describe, expect, it } from 'vitest';
import { pairingExtensionId } from './extension-id.js';

function setRuntime(runtime: unknown): void {
  (globalThis as any).chrome = { runtime };
}

afterEach(() => {
  delete (globalThis as any).chrome;
});

describe('pairingExtensionId', () => {
  it('uses the runtime id on Chromium', () => {
    setRuntime({
      id: 'abcdefghijklmnopabcdefghijklmnop',
      getURL: (path: string) => `chrome-extension://abcdefghijklmnopabcdefghijklmnop/${path}`,
    });
    expect(pairingExtensionId()).toBe('abcdefghijklmnopabcdefghijklmnop');
  });

  it('uses the per-install uuid from the moz-extension url on Firefox', () => {
    setRuntime({
      id: 'aevra-browser@the-long-ride.dev',
      getURL: (path: string) => `moz-extension://0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d/${path}`,
    });
    expect(pairingExtensionId()).toBe('0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d');
  });

  it('falls back to the runtime id when there is no usable extension url', () => {
    setRuntime({ id: 'mock-ext-id' });
    expect(pairingExtensionId()).toBe('mock-ext-id');
    setRuntime({ id: 'mock-ext-id', getURL: () => '' });
    expect(pairingExtensionId()).toBe('mock-ext-id');
  });

  it('is empty when the runtime is unavailable', () => {
    setRuntime(undefined);
    expect(pairingExtensionId()).toBe('');
  });
});
