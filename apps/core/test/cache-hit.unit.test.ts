import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canonicalJson,
  canonicalizeValue,
} from '../../../packages/mcp-tools/src/canonical-json.js';
import {
  proxyToolDefinitions,
  upstreamCatalogFingerprint,
} from '../../../packages/mcp-tools/src/upstream-catalog.js';
import {
  McpResponseCache,
  buildCachedResponseBody,
  etagMatchesRequest,
} from '../src/mcp/response-cache.js';
import { ReadVersionCache, readScopeKey } from '../src/operations/read-version-cache.js';

function fakeUpstreamPort(order: 'ab' | 'ba', extraDescription = 'Run query') {
  const servers =
    order === 'ab'
      ? [
          { id: 's1', name: 'alpha', risk: 'low', enabled: true, state: 'active' },
          { id: 's2', name: 'zeta', risk: 'low', enabled: true, state: 'active' },
        ]
      : [
          { id: 's2', name: 'zeta', risk: 'low', enabled: true, state: 'active' },
          { id: 's1', name: 'alpha', risk: 'low', enabled: true, state: 'active' },
        ];
  const alphaProps =
    order === 'ab'
      ? { query: { type: 'string', description: 'Search text' }, limit: { type: 'number' } }
      : { limit: { type: 'number' }, query: { description: 'Search text', type: 'string' } };
  const catalogs: Record<string, any> = {
    alpha: {
      tools: [
        {
          name: 'search',
          description: extraDescription,
          inputSchema: { required: ['query'], properties: alphaProps, type: 'object' },
        },
      ],
      resources: [],
      prompts: [],
    },
    zeta: {
      tools: [
        { name: 'ping', description: 'Ping', inputSchema: { properties: {}, type: 'object' } },
      ],
      resources: [],
      prompts: [],
    },
  };
  return {
    list: () => servers,
    catalogByName: (name: string) => catalogs[name],
  } as any;
}

test('canonicalJson and upstream catalog preserve byte-identical order across shuffles', () => {
  const a = canonicalizeValue({ z: 1, nested: { b: 2, a: [3, { y: 1, x: 2 }] }, a: 'ok' });
  const b = canonicalizeValue({ a: 'ok', nested: { a: [3, { x: 2, y: 1 }], b: 2 }, z: 1 });
  assert.equal(canonicalJson(a), canonicalJson(b));
  assert.equal(JSON.stringify(a), JSON.stringify(b));

  const portAB = fakeUpstreamPort('ab');
  const portBA = fakeUpstreamPort('ba');
  assert.equal(
    JSON.stringify(proxyToolDefinitions(portAB)),
    JSON.stringify(proxyToolDefinitions(portBA)),
  );
  assert.equal(upstreamCatalogFingerprint(portAB), upstreamCatalogFingerprint(portBA));
  assert.notEqual(
    upstreamCatalogFingerprint(portAB),
    upstreamCatalogFingerprint(fakeUpstreamPort('ab', 'Changed description')),
  );
});

test('McpResponseCache handles LRU promotion, TTL expiry, ETags, and hit stats', () => {
  let clock = 1_000;
  const cache = new McpResponseCache(2, 500, () => clock);
  assert.equal(cache.get('k1'), null);
  const e1 = cache.set('k1', { tools: ['a'] });
  cache.set('k2', { tools: ['b'] });
  // Touch k1 so k2 is LRU before k3 forces eviction.
  assert.equal(cache.get('k1')?.etag, e1.etag);
  cache.set('k3', { tools: ['c'] });
  assert.notEqual(cache.get('k1'), null);
  assert.equal(cache.get('k2'), null);

  assert.equal(etagMatchesRequest({ headers: { 'if-none-match': e1.etag } } as any, e1.etag), true);
  assert.equal(
    etagMatchesRequest(
      { headers: { 'if-none-match': `"other", ${e1.etag.replace(/^W\//, '')}` } } as any,
      e1.etag,
    ),
    true,
  );
  assert.equal(etagMatchesRequest({ headers: { 'if-none-match': '*' } } as any, e1.etag), true);
  assert.equal(
    etagMatchesRequest({ headers: { 'if-none-match': '"nope"' } } as any, e1.etag),
    false,
  );
  assert.deepEqual(JSON.parse(buildCachedResponseBody(e1, 42)), {
    jsonrpc: '2.0',
    id: 42,
    result: { tools: ['a'] },
  });

  clock += 600;
  assert.equal(cache.get('k1'), null);
  assert.equal(cache.stats().evictions, 1);
  assert.ok(cache.stats().hits >= 2 && cache.stats().misses >= 3 && cache.stats().bytesSaved > 0);
  cache.invalidate();
  assert.equal(cache.stats().entries, 0);
});

test('ReadVersionCache enforces true LRU, cross-session connection scope reuse, and invalidation', () => {
  const scopeA = readScopeKey({
    connectionKind: 'oauth',
    connectionId: 'conn-1',
    subject: 'sub-1',
    actor: 'oauth:gem',
  });
  const scopeB = readScopeKey({
    connectionKind: 'oauth',
    connectionId: 'conn-2',
    subject: 'sub-2',
    actor: 'oauth:gem',
  });
  assert.notEqual(scopeA, scopeB);

  const reads = new ReadVersionCache(2);
  reads.put({
    sessionId: 'ses-1',
    workspaceId: 'w1',
    path: '/a.ts',
    hash: 'h1',
    content: 'a',
    storedAt: 1,
    scopeKey: scopeA,
  });
  reads.put({
    sessionId: 'ses-1',
    workspaceId: 'w1',
    path: '/b.ts',
    hash: 'h2',
    content: 'b',
    storedAt: 2,
    scopeKey: scopeA,
  });

  // Rotating session ses-2 under the same connection scope reads /a.ts (cross-session hit + LRU promotion).
  const hit = reads.get('ses-2', 'w1', '/a.ts', 'h1', scopeA);
  assert.equal(hit?.content, 'a');
  assert.equal(reads.get('ses-2', 'w1', '/a.ts', 'h1', scopeB), null);

  // Inserting /c.ts evicts cold /b.ts rather than hot /a.ts.
  reads.put({
    sessionId: 'ses-2',
    workspaceId: 'w1',
    path: '/c.ts',
    hash: 'h3',
    content: 'c',
    storedAt: 3,
    scopeKey: scopeA,
  });
  assert.equal(reads.get('ses-1', 'w1', '/a.ts', 'h1', scopeA)?.content, 'a');
  assert.equal(reads.get('ses-1', 'w1', '/b.ts', 'h2', scopeA), null);

  reads.invalidatePath('w1', '/a.ts');
  assert.equal(reads.get('ses-1', 'w1', '/a.ts', 'h1', scopeA), null);
  assert.ok(reads.stats().crossSessionHits >= 1 && reads.stats().evictions === 1);
  reads.clearScope(scopeA!);
  assert.equal(reads.stats().entries, 0);
});
