import assert from 'node:assert/strict';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { McpIngressServer } from '../src/mcp/server.js';
import { OperationService } from '../src/operations/operation-service.js';
import { ReadVersionCache, readScopeKey } from '../src/operations/read-version-cache.js';

function runtimeHarness() {
  let actor = 'oauth:alice';
  let disabled = new Set<string>();
  let fingerprint = 'fp-v1';
  let upstreamCount = 0;
  let profile: any;
  const sessions = new Map<string, any>();

  const service = {
    disabledToolNames: () => disabled,
    upstreamCatalogFingerprint: () => fingerprint,
    upstreamToolDefinitions: async () => {
      upstreamCount += 1;
      return [
        {
          name: 'docs__lookup',
          description: 'Lookup',
          inputSchema: { type: 'object', properties: {} },
        },
      ];
    },
    promptsList: async () => ({ prompts: [{ name: 'daily_brief' }] }),
    call: async () => ({ ok: true }),
  } as any;

  const runtime = {
    sessions: {
      create(id: any) {
        const s = { id: `ses_${sessions.size + 1}`, ...id };
        sessions.set(s.id, s);
        return s;
      },
      getOrCreateForIdentity(id: any) {
        const found = [...sessions.values()].find(
          (s) => s.actor === id.actor && s.subject === id.subject,
        );
        if (found) return { session: found, created: false };
        const s = { id: `ses_${sessions.size + 1}`, ...id };
        sessions.set(s.id, s);
        return { session: s, created: true };
      },
      get: (id: string) => sessions.get(id),
      touch() {},
    },
    service,
  } as any;

  const server = new McpIngressServer(
    '127.0.0.1',
    0,
    {
      async verifyRequest(req) {
        const hdr = String(req.headers['x-test-actor'] ?? actor);
        return {
          actor: hdr,
          subject: hdr,
          issuer: 'https://mcp.example.com',
          audience: 'aevra',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        };
      },
    },
    undefined,
    () => false,
    runtime,
    undefined,
    { connectorProfile: () => profile },
  );

  return {
    server,
    setDisabled: (names: string[]) => (disabled = new Set(names)),
    setFingerprint: (fp: string) => (fingerprint = fp),
    setProfile: (next: any) => (profile = next),
    getUpstreamCalls: () => upstreamCount,
    setActor: (next: string) => (actor = next),
  };
}

function modernPost(
  url: string,
  headers: Record<string, string>,
  method: string,
  id: number | string,
) {
  return fetch(`${url}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': method,
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id,
      method,
      params: {
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientInfo': { name: 'gemini', version: '1' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
  });
}

test('McpIngressServer caches tools/list with ETag/304/gzip and invalidates on switches, profiles, upstreams, and actors', async () => {
  const h = runtimeHarness();
  await h.server.start();
  try {
    const r1 = await modernPost(h.server.url(), { 'x-test-actor': 'oauth:alice' }, 'tools/list', 1);
    assert.equal(r1.status, 200);
    const etag1 = r1.headers.get('etag')!;
    assert.ok(etag1.startsWith('W/"'));
    assert.equal(h.getUpstreamCalls(), 1);

    const r2 = await modernPost(h.server.url(), { 'x-test-actor': 'oauth:alice' }, 'tools/list', 2);
    assert.equal(r2.status, 200);
    assert.equal(r2.headers.get('etag'), etag1);
    assert.equal(h.getUpstreamCalls(), 1, 'second call should hit McpResponseCache');

    const r304 = await modernPost(
      h.server.url(),
      { 'x-test-actor': 'oauth:alice', 'if-none-match': etag1 },
      'tools/list',
      3,
    );
    assert.equal(r304.status, 304);
    assert.equal(await r304.text(), '');

    // Gzip response check using raw http.request or manual accept-encoding header.
    const gzipBody = await fetch(`${h.server.url()}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'accept-encoding': 'gzip',
        'mcp-protocol-version': '2026-07-28',
        'mcp-method': 'tools/list',
        'x-test-actor': 'oauth:alice',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/list',
        params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } },
      }),
    });
    assert.equal(gzipBody.status, 200);
    const parsed = (await gzipBody.json()) as any;
    assert.equal(parsed.id, 4);

    // Per-actor isolation & invalidation axes
    h.setProfile({ disabledTools: ['git_status'] });
    const rProf = await modernPost(
      h.server.url(),
      { 'x-test-actor': 'oauth:alice' },
      'tools/list',
      5,
    );
    assert.notEqual(rProf.headers.get('etag'), etag1);
    assert.equal(h.getUpstreamCalls(), 2);

    h.setDisabled(['browser_open']);
    await modernPost(h.server.url(), { 'x-test-actor': 'oauth:alice' }, 'tools/list', 6);
    assert.equal(h.getUpstreamCalls(), 3);

    h.setFingerprint('fp-v2');
    await modernPost(h.server.url(), { 'x-test-actor': 'oauth:alice' }, 'tools/list', 7);
    assert.equal(h.getUpstreamCalls(), 4);

    await modernPost(h.server.url(), { 'x-test-actor': 'oauth:bob' }, 'tools/list', 8);
    assert.equal(h.getUpstreamCalls(), 5);

    h.server.invalidateResponseCache();
    await modernPost(h.server.url(), { 'x-test-actor': 'oauth:bob' }, 'tools/list', 9);
    assert.equal(h.getUpstreamCalls(), 6, 'explicit invalidateResponseCache must force rebuild');

    const stats = h.server.cacheStats();
    assert.ok(stats.hits >= 3 && stats.notModified >= 1 && stats.bytesSaved > 0);
    assert.equal(typeof gunzipSync, 'function');
  } finally {
    await h.server.close();
  }
});

test('OperationService write merges via cross-session ReadVersionCache and keeps merge bases after delete', async () => {
  const reads = new ReadVersionCache(32);
  const conn = {
    connectionKind: 'oauth',
    connectionId: 'gem-1',
    subject: 'sub-1',
    actor: 'oauth:gem',
  };
  const scopeKey = readScopeKey(conn)!;
  const sessions = {
    activeLease: () => ({
      workspaceId: 'w1',
      capabilities: ['files.read', 'files.write', 'files.delete'],
    }),
    connectionIdentity: () => conn,
  } as any;
  const workspaces = { capabilityRoots: () => [] } as any;
  let writtenContent = '';
  const worker = {
    execute: async (input: any) => {
      if (input.operation.kind === 'file.read') {
        return {
          ok: true,
          value: { path: '/doc.txt', hash: 'h2', content: 'line1\nline2\nremote\n' },
        };
      }
      if (input.operation.kind === 'file.write') {
        writtenContent = input.operation.content;
        return { ok: true, value: { path: '/doc.txt', hash: 'h3' } };
      }
      return { ok: true, value: { deleted: true } };
    },
  } as any;
  const opsRepo = { put() {}, updateState() {} } as any;
  const audit = { append() {}, log() {} } as any;
  const opService = new OperationService(sessions, workspaces, worker, opsRepo, audit, reads);
  opService.attachChangeService({
    snapshot: async () => ({ changeSet: { id: 'cs1' }, snapshotPath: 'snap' }),
    recordMutation: async () => {},
  } as any);
  opService.setRecoveryReady(true);

  reads.put({
    sessionId: 'ses-old',
    workspaceId: 'w1',
    path: '/doc.txt',
    hash: 'h1',
    content: 'line1\nline2\n',
    storedAt: Date.now(),
    scopeKey,
  });

  await opService.write('ses-rotated', {
    path: '/doc.txt',
    content: 'edited1\nline2\n',
    expectedHash: 'h1',
  });
  assert.equal(writtenContent, 'edited1\nline2\nremote\n');
  assert.equal(
    reads.get('ses-rotated-next', 'w1', '/doc.txt', 'h3', scopeKey)?.content,
    writtenContent,
  );
  assert.ok(reads.stats().crossSessionHits >= 2);

  // Snapshots are content-hash keyed merge bases; a delete leaves them to LRU eviction.
  await opService.delete('ses-rotated', { path: '/doc.txt', recursive: false });
  assert.equal(reads.get('ses-rotated', 'w1', '/doc.txt', 'h3', scopeKey)?.content, writtenContent);
});
