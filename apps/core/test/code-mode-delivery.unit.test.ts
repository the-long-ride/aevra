import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import test from 'node:test';
import { codeModeCredential, codeModeDelivery } from '../src/mcp/code-mode-delivery.js';

test('final delivery discards results if permissions change after async hooks', async () => {
  const response = new EventEmitter() as ServerResponse;
  const fence = codeModeDelivery(
    { method: 'tools/call', id: 42, params: { name: 'code_mode' } },
    response,
  )!;
  let allowed = true;
  fence.guard(() => {
    if (!allowed) throw new Error('detail must not be sent');
  });
  const result = { result: 'private result' };
  assert.equal(fence.beforeSend(result), result);
  await Promise.resolve();
  allowed = false;
  const serialized = JSON.stringify(fence.beforeSend(result));
  assert.match(serialized, /UNAUTHORIZED/);
  assert.doesNotMatch(serialized, /private result|must not be sent/);
  response.emit('close');
  assert.equal(fence.signal.aborted, true);
  fence.dispose();
  assert.equal(response.listenerCount('close'), 0);
});

test('bearer expiry and revocation are checked without forwarding credentials', () => {
  const expiration = Date.now() + 60_000;
  const request = {
    headers: { authorization: 'Bearer test-local-bearer' },
  } as import('node:http').IncomingMessage;
  const actor = {
    subject: 'connection',
    connectionId: 'connection',
    actor: 'oauth:sample',
    issuer: 'https://aevra.invalid',
    audience: 'https://aevra.invalid/mcp',
    expiresAt: new Date(expiration).toISOString(),
  };
  let valid = true;
  const oauth = {
    issuer: actor.issuer,
    resource: actor.audience,
    isAccessTokenCurrent(token: string) {
      assert.equal(token, 'test-local-bearer');
      return valid;
    },
  } as unknown as import('../src/auth/oauth.js').AevraOAuthService;
  const credential = codeModeCredential(actor, request, oauth);
  assert.equal(credential(), true);
  valid = false;
  assert.equal(credential(), false);
  assert.equal(
    codeModeCredential({ ...actor, expiresAt: new Date(0).toISOString() }, request)(),
    false,
  );
});
