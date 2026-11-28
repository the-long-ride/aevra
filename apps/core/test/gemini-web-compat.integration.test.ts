import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { AevraDatabase } from '../../../packages/store/src/database.js';
import { OAuthRepository } from '../../../packages/store/src/oauth.js';
import { SessionRepository } from '../../../packages/store/src/sessions.js';
import { handleJsonRpc } from '../../../packages/mcp-tools/src/register.js';
import { AevraOAuthService } from '../src/auth/oauth.js';
import { matchesRegisteredRedirectUri, validateRedirectUri } from '../src/auth/oauth-helpers.js';
import { configureMcpHttpTimeouts } from '../src/mcp/transport-policy.js';
import { McpIngressServer } from '../src/mcp/server.js';
import { CapabilityProfileService } from '../src/policy/capabilities.js';
import { SessionManager } from '../src/sessions/session-manager.js';

const verifier = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~';
const challenge = createHash('sha256').update(verifier).digest('base64url');

async function fixture() {
  const db = AevraDatabase.open(':memory:');
  const oauth = new AevraOAuthService(new OAuthRepository(db.raw()), {
    issuer: 'https://mcp.example.com',
    resource: 'https://mcp.example.com/mcp',
  });
  const sessions = new SessionManager(
    new SessionRepository(db.raw()),
    new CapabilityProfileService(db.raw()),
  );
  const service = {
    async call() {
      return { ok: true };
    },
  };
  const handler = async (req: http.IncomingMessage, res: http.ServerResponse, identity: any) => {
    const body = await new Promise<any>((resolve) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => resolve(raw ? JSON.parse(raw) : {}));
    });
    const out = await handleJsonRpc(service as any, 's-static', body);
    res.statusCode = 200;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ...out, actor: identity.actor }));
  };
  const server = new McpIngressServer(
    '127.0.0.1',
    0,
    undefined,
    handler,
    () => false,
    undefined,
    undefined,
    {
      oauth,
    },
  );
  await server.start();
  const runtimeServer = new McpIngressServer(
    '127.0.0.1',
    0,
    {
      async verifyRequest(req) {
        if (req.headers['cf-access-jwt-assertion'] === 'ok') {
          return {
            actor: 'oauth:gemini@relay',
            subject: 'sub-gemini',
            issuer: 'https://mcp.example.com',
            audience: 'https://mcp.example.com/mcp',
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          };
        }
        throw new Error('unauthorized');
      },
    } as any,
    undefined,
    () => false,
    { sessions, service } as any,
    undefined,
    { oauth },
  );
  await runtimeServer.start();
  return {
    db,
    oauth,
    server,
    runtimeServer,
    base: server.url(),
    runtimeBase: runtimeServer.url(),
    async close() {
      await runtimeServer.close();
      await server.close();
      db.close();
    },
  };
}

test('Gemini Web bare googleusercontent relay DCR matches /r/<binding> and rotates refresh tokens', async () => {
  const f = await fixture();
  try {
    const reg = await fetch(`${f.base}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Gemini Web',
        redirect_uris: [
          'https://oauth-redirect.googleusercontent.com',
          'https://oauth-redirect-sandbox.googleusercontent.com',
        ],
        token_endpoint_auth_method: 'none',
      }),
    });
    assert.equal(reg.status, 201);
    const client = (await reg.json()) as any;

    const boundRedirect = 'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-42';
    const authorize = new URL(`${f.base}/oauth/authorize`);
    authorize.searchParams.set('client_id', client.client_id);
    authorize.searchParams.set('redirect_uri', boundRedirect);
    authorize.searchParams.set('response_type', 'code');
    authorize.searchParams.set('scope', 'mcp offline_access');
    authorize.searchParams.set('resource', 'https://mcp.example.com/mcp');
    authorize.searchParams.set('code_challenge', challenge);
    authorize.searchParams.set('code_challenge_method', 'S256');
    authorize.searchParams.set('state', 'gem-state');

    const authPage = await fetch(authorize);
    assert.equal(authPage.status, 200);
    const requestId = (await authPage.text()).match(/data-request-id="([^"]+)"/)?.[1];
    assert.ok(requestId);
    f.oauth.approveAuthorization(requestId);
    const cont = await fetch(
      `${f.base}/oauth/authorize/continue?request_id=${encodeURIComponent(requestId)}`,
      {
        redirect: 'manual',
      },
    );
    assert.equal(cont.status, 302);
    const loc = new URL(cont.headers.get('location')!);
    assert.equal(`${loc.origin}${loc.pathname}`, boundRedirect);
    const code = loc.searchParams.get('code')!;

    const tokRes = await fetch(`${f.base}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: client.client_id,
        code,
        redirect_uri: boundRedirect,
        code_verifier: verifier,
      }),
    });
    assert.equal(tokRes.status, 200);
    const tokens = (await tokRes.json()) as any;
    assert.ok(tokens.access_token && tokens.refresh_token);

    const refreshRes = await fetch(`${f.base}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: client.client_id,
        refresh_token: tokens.refresh_token,
      }),
    });
    assert.equal(refreshRes.status, 200);
    const refreshed = (await refreshRes.json()) as any;
    assert.notEqual(refreshed.refresh_token, tokens.refresh_token);

    const mcp = await fetch(`${f.base}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${refreshed.access_token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping' }),
    });
    assert.equal(mcp.status, 200);
    assert.deepEqual(await mcp.json(), {
      jsonrpc: '2.0',
      id: 7,
      result: {},
      actor: 'oauth:Gemini Web@https://oauth-redirect.googleusercontent.com',
    });
  } finally {
    await f.close();
  }
});

test('relay redirect matching blocks tampered paths, lookalikes, and embedded credentials', () => {
  const registered = ['https://oauth-redirect.googleusercontent.com'];
  assert.equal(
    matchesRegisteredRedirectUri(registered, 'https://oauth-redirect.googleusercontent.com/r/abc'),
    true,
  );
  assert.equal(
    matchesRegisteredRedirectUri(registered, 'https://oauth-redirect.googleusercontent.com/other'),
    false,
  );
  assert.equal(
    matchesRegisteredRedirectUri(registered, 'https://oauth-redirect.googleusercontent.com/r/'),
    false,
  );
  assert.equal(
    matchesRegisteredRedirectUri(
      registered,
      'https://oauth-redirect.googleusercontent.com.evil.com/r/abc',
    ),
    false,
  );
  assert.throws(() =>
    validateRedirectUri('https://user:pass@oauth-redirect.googleusercontent.com/r/abc'),
  );
});

test('OIDC discovery aliases, CORS headers, 405, ping, notifications/* 202, WWW-Authenticate, and HTTP timeouts', async () => {
  const raw = http.createServer();
  configureMcpHttpTimeouts(raw);
  assert.equal(raw.keepAliveTimeout, 65_000);
  assert.equal(raw.headersTimeout, 70_000);
  assert.equal(raw.requestTimeout, 600_000);

  const f = await fixture();
  try {
    for (const p of [
      '/.well-known/openid-configuration',
      '/.well-known/openid-configuration/mcp',
      '/mcp/.well-known/openid-configuration',
    ]) {
      const r = await fetch(`${f.base}${p}`);
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('cache-control'), 'no-store');
      assert.equal(r.headers.get('access-control-allow-origin'), '*');
      assert.ok(((await r.json()) as any).registration_endpoint);
    }
    assert.equal((await fetch(`${f.base}/.well-known/oauth-unknown`)).status, 404);

    const opt = await fetch(`${f.runtimeBase}/mcp`, { method: 'OPTIONS' });
    assert.equal(opt.status, 204);
    assert.match(opt.headers.get('access-control-allow-methods') ?? '', /DELETE/);
    assert.match(opt.headers.get('access-control-allow-headers') ?? '', /Mcp-Method/);
    assert.match(opt.headers.get('access-control-allow-headers') ?? '', /If-None-Match/);
    assert.equal(
      opt.headers.get('access-control-expose-headers'),
      'WWW-Authenticate, MCP-Session-Id',
    );

    const unauth = await fetch(`${f.runtimeBase}/mcp`, { method: 'POST', body: '{}' });
    assert.equal(unauth.status, 401);
    assert.doesNotMatch(unauth.headers.get('www-authenticate') ?? '', /error="invalid_token"/);

    const badTok = await fetch(`${f.runtimeBase}/mcp`, {
      method: 'POST',
      headers: { authorization: 'Bearer wrong' },
      body: '{}',
    });
    assert.equal(badTok.status, 401);
    assert.match(badTok.headers.get('www-authenticate') ?? '', /error="invalid_token"/);

    const getRes = await fetch(`${f.runtimeBase}/mcp`, {
      headers: { 'cf-access-jwt-assertion': 'ok' },
    });
    assert.equal(getRes.status, 405);
    assert.equal(getRes.headers.get('allow'), 'POST, DELETE, OPTIONS');

    const init = await fetch(`${f.runtimeBase}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-access-jwt-assertion': 'ok' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18' },
      }),
    });
    const sid = init.headers.get('mcp-session-id')!;

    const pingLegacy = await fetch(`${f.runtimeBase}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-access-jwt-assertion': 'ok',
        'mcp-session-id': sid,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
    });
    assert.equal(pingLegacy.status, 200);
    assert.deepEqual(await pingLegacy.json(), { jsonrpc: '2.0', id: 2, result: {} });

    const notifLegacy = await fetch(`${f.runtimeBase}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-access-jwt-assertion': 'ok',
        'mcp-session-id': sid,
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
    assert.equal(notifLegacy.status, 202);
    assert.equal(await notifLegacy.text(), '');

    const notifModern = await fetch(`${f.runtimeBase}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-access-jwt-assertion': 'ok',
        'mcp-protocol-version': '2026-07-28',
        'mcp-method': 'notifications/cancelled',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        method: 'notifications/cancelled',
        params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } },
      }),
    });
    assert.equal(notifModern.status, 202);
    assert.equal(await notifModern.text(), '');
  } finally {
    await f.close();
  }
});
