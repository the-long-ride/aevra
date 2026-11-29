import assert from 'node:assert/strict';
import test from 'node:test';
import { mintExtensionToken } from '../../security/src/extension-token.js';
import { ExtensionServer } from '../src/extension-server.js';
import { connectFakeExtension } from './fake-extension.js';
import { KEY, openRaw, until } from './raw-ws-client.js';

const secret = Buffer.from('d'.repeat(64), 'hex');
const chromeId = 'abcdefghijklmnopabcdefghijklmnop';
const firefoxId = '0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d';

function tokenFor(extensionId: string): string {
  return mintExtensionToken(secret, {
    extensionId,
    epoch: 1,
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
}

async function withServer(
  extensionId: string,
  run: (server: ExtensionServer, port: number, url: string) => Promise<void>,
): Promise<void> {
  const server = new ExtensionServer({ secret, extensionId, epoch: () => 1 });
  const address = await server.start({ port: 0 });
  try {
    await run(server, address.port, address.url);
  } finally {
    await server.stop();
  }
}

test('a moz-extension origin completes the upgrade', async () => {
  await withServer(firefoxId, async (_server, port) => {
    const client = await openRaw(port, [`Origin: moz-extension://${firefoxId}`, KEY]);
    assert.match(client.head, /^HTTP\/1\.1 101 /);
    client.socket.destroy();
  });
});

test('a Firefox-origin socket with a matching token is admitted and answers commands', async () => {
  await withServer(firefoxId, async (server, _port, url) => {
    const peer = await connectFakeExtension(url, firefoxId, {
      origin: `moz-extension://${firefoxId}`,
      token: tokenFor(firefoxId),
    });
    peer.onCommand(() => ({
      tabs: [{ tabId: 't1', url: 'https://example.com', title: 'x', active: true }],
    }));
    await until(() => server.peer() !== null);
    const result = await server.call('tabs', { action: 'list' }, 2000);
    assert.equal((result as any).tabs[0].tabId, 't1');
    peer.destroy();
  });
});

test('a token minted for a Chromium id is refused on a Firefox origin', async () => {
  await withServer(chromeId, async (server, _port, url) => {
    const peer = await connectFakeExtension(url, firefoxId, {
      origin: `moz-extension://${firefoxId}`,
      token: tokenFor(chromeId),
    });
    await until(() => peer.received.length > 0);
    assert.deepEqual(peer.received, [{ type: 'auth_error', code: 'AUTH_REJECTED' }]);
    assert.equal(server.peer(), null);
  });
});

test('a token minted for another Firefox UUID is refused', async () => {
  const other = 'ffffffff-4e5f-6a7b-8c9d-0e1f2a3b4c5d';
  await withServer(firefoxId, async (server, _port, url) => {
    const peer = await connectFakeExtension(url, other, {
      origin: `moz-extension://${other}`,
      token: tokenFor(firefoxId),
    });
    await until(() => peer.received.length > 0);
    assert.deepEqual(peer.received, [{ type: 'auth_error', code: 'AUTH_REJECTED' }]);
    assert.equal(server.peer(), null);
  });
});

test('malformed moz-extension origins are dropped before the handshake', async () => {
  await withServer(firefoxId, async (_server, port) => {
    for (const origin of [
      'moz-extension://evil.com',
      `moz-extension://${firefoxId}/`,
      `moz-extension://${firefoxId}/options.html`,
      `moz-extension://${firefoxId.toUpperCase()}`,
      `moz-extension://${firefoxId.slice(0, -1)}`,
      `moz-extension://${firefoxId}0`,
      `moz-extension://${firefoxId}.x`,
    ]) {
      const client = await openRaw(port, [`Origin: ${origin}`, KEY]);
      await until(() => client.isClosed());
      assert.equal(client.head, '', origin);
    }
  });
});

test('Chromium origins behave as before', async () => {
  await withServer(chromeId, async (_server, port) => {
    const ok = await openRaw(port, [`Origin: chrome-extension://${chromeId}`, KEY]);
    assert.match(ok.head, /^HTTP\/1\.1 101 /);
    ok.socket.destroy();
    for (const origin of [
      `chrome-extension://${chromeId}/`,
      `chrome-extension://${chromeId}.x`,
      `chrome-extension://${chromeId.toUpperCase()}`,
    ]) {
      const client = await openRaw(port, [`Origin: ${origin}`, KEY]);
      await until(() => client.isClosed());
      assert.equal(client.head, '', origin);
    }
  });
});
