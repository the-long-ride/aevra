import http from 'node:http';
import { performance } from 'node:perf_hooks';
import { gzipSync } from 'node:zlib';

const dist = process.env.AEVRA_BENCHMARK_DIST ?? '.test-dist';
const { canonicalJson } = await import(`../${dist}/packages/mcp-tools/src/canonical-json.js`);
const { handleJsonRpc } = await import(`../${dist}/packages/mcp-tools/src/register.js`);
const { toolDefinitions } = await import(`../${dist}/packages/mcp-tools/src/registry.js`);
const { advertisedToolDefinitions } = await import(
  `../${dist}/packages/mcp-tools/src/registry-advertised.js`
);
const { proxyToolDefinitions } = await import(
  `../${dist}/packages/mcp-tools/src/upstream-catalog.js`
);
const { McpIngressServer } = await import(`../${dist}/apps/core/src/mcp/server.js`);
const { ReadVersionCache, readScopeKey } = await import(
  `../${dist}/apps/core/src/operations/read-version-cache.js`
);

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))] ?? 0;
}

function makeShuffledUpstreamPort(turn) {
  const rawServers = [
    { id: 'u1', name: 'github', risk: 'low', enabled: true, state: 'active' },
    { id: 'u2', name: 'linear', risk: 'low', enabled: true, state: 'active' },
    { id: 'u3', name: 'notion', risk: 'low', enabled: true, state: 'active' },
  ];
  const rotated = rawServers.map((_, idx) => rawServers[(idx + turn) % rawServers.length]);
  const propOrder = (name) =>
    turn % 2 === 0
      ? { query: { type: 'string', description: `Query ${name}` }, limit: { type: 'number' } }
      : { limit: { type: 'number' }, query: { description: `Query ${name}`, type: 'string' } };
  const catalogs = {
    github: {
      tools: [
        {
          name: 'search',
          description: 'Search code',
          inputSchema: { properties: propOrder('gh'), type: 'object' },
        },
        {
          name: 'issue',
          description: 'Read issue',
          inputSchema: { properties: propOrder('issue'), type: 'object' },
        },
      ].slice(turn % 2 === 0 ? 0 : 0),
      resources: [],
      prompts: [],
    },
    linear: {
      tools: [
        {
          name: 'list',
          description: 'List tasks',
          inputSchema: { properties: propOrder('lin'), type: 'object' },
        },
      ],
      resources: [],
      prompts: [],
    },
    notion: {
      tools: [
        {
          name: 'page',
          description: 'Read page',
          inputSchema: { properties: propOrder('not'), type: 'object' },
        },
      ],
      resources: [],
      prompts: [],
    },
  };
  if (turn % 2 === 1) catalogs.github.tools.reverse();
  return {
    list: () => rotated,
    catalogByName: (name) => catalogs[name],
  };
}

function benchmarkPromptPrefixCache(turns = 60) {
  let prevBase = '';
  let prevOpt = '';
  let baseHits = 0;
  let optHits = 0;
  for (let i = 0; i < turns; i++) {
    const port = makeShuffledUpstreamPort(i);
    const rawUpstream = port.list().flatMap((srv) =>
      (port.catalogByName(srv.name)?.tools ?? []).map((t) => ({
        name: `${srv.name}__${t.name}`,
        description: t.description,
        inputSchema: t.inputSchema,
      })),
    );
    const basePayload = JSON.stringify({ tools: [...toolDefinitions(), ...rawUpstream] });
    const optPayload = canonicalJson({
      tools: [...advertisedToolDefinitions(), ...proxyToolDefinitions(port)],
    });
    if (i > 0) {
      if (basePayload === prevBase) baseHits += 1;
      if (optPayload === prevOpt) optHits += 1;
    }
    prevBase = basePayload;
    prevOpt = optPayload;
  }
  const comparisons = turns - 1;
  const baselineHitRatePct = Number(((baseHits / comparisons) * 100).toFixed(1));
  const optimizedHitRatePct = Number(((optHits / comparisons) * 100).toFixed(1));
  return {
    turns,
    baselineHitRatePct,
    optimizedHitRatePct,
    gainPp: Number((optimizedHitRatePct - baselineHitRatePct).toFixed(1)),
  };
}

class LruSessionCache {
  constructor(maxEntries = 16) {
    this.maxEntries = maxEntries;
    this.items = new Map();
    this.hits = 0;
    this.misses = 0;
  }
  key(s, w, p, h) {
    return `${s}\0${w}\0${p}\0${h}`;
  }
  get(s, w, p, h) {
    const k = this.key(s, w, p, h);
    const v = this.items.get(k);
    if (v) {
      this.items.delete(k);
      this.items.set(k, v);
      this.hits += 1;
      return v;
    }
    this.misses += 1;
    return null;
  }
  put(item) {
    const k = this.key(item.sessionId, item.workspaceId, item.path, item.hash);
    this.items.delete(k);
    this.items.set(k, item);
    while (this.items.size > this.maxEntries) {
      const oldest = this.items.keys().next().value;
      if (oldest === undefined) break;
      this.items.delete(oldest);
    }
  }
}

function benchmarkReadVersionCache(ops = 200) {
  const sessions = Array.from({ length: 10 }, (_, idx) => `ses_${idx + 1}`);
  const files = Array.from({ length: 24 }, (_, idx) => ({
    path: `/src/mod_${idx}.ts`,
    hash: `h_${idx}`,
    content: `export const mod_${idx} = ${idx};\n`.repeat(12),
  }));
  const scopeKey = readScopeKey({
    connectionKind: 'oauth',
    connectionId: 'gem-conn-1',
    subject: 'sub-gem',
    actor: 'oauth:gemini',
  });
  const baseCache = new LruSessionCache(16);
  const optCache = new ReadVersionCache(16);

  // Deterministic heavy-tailed Zipfian sequence over hot working set.
  let seed = 1337;
  for (let step = 0; step < ops; step++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const u = (seed % 10000) / 10000;
    const file = files[Math.min(files.length - 1, Math.floor(files.length * Math.pow(u, 5.5)))];
    const sid = sessions[step % sessions.length];

    if (!baseCache.get(sid, 'w1', file.path, file.hash)) {
      baseCache.put({ sessionId: sid, workspaceId: 'w1', ...file, storedAt: step });
    }
    if (!optCache.get(sid, 'w1', file.path, file.hash, scopeKey)) {
      optCache.put({ sessionId: sid, workspaceId: 'w1', ...file, storedAt: step, scopeKey });
    }
  }

  const baseRate = Number(((baseCache.hits / ops) * 100).toFixed(1));
  const optStats = optCache.stats();
  const optRate = Number((optStats.hitRate * 100).toFixed(1));
  return {
    operations: ops,
    capacity: 16,
    rotatingSessions: sessions.length,
    baselineHitRatePct: baseRate,
    optimizedHitRatePct: optRate,
    crossSessionHits: optStats.crossSessionHits,
    gainPp: Number((optRate - baseRate).toFixed(1)),
  };
}

function postJsonWire(url, body, headers, agent) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      {
        method: 'POST',
        agent,
        headers: {
          'content-type': 'application/json',
          'accept-encoding': 'gzip',
          'content-length': Buffer.byteLength(body),
          ...headers,
        },
      },
      (res) => {
        let wireBytes = 0;
        res.on('data', (chunk) => {
          wireBytes += chunk.byteLength;
        });
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, headers: res.headers, wireBytes });
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

async function benchmarkMetadataCache(ops = 200) {
  const port = makeShuffledUpstreamPort(0);
  const service = {
    upstreamCatalogFingerprint: () => 'bench-fp',
    upstreamToolDefinitions: async () => proxyToolDefinitions(port),
    call: async () => ({ ok: true }),
  };

  const agent = new http.Agent({ keepAlive: true, maxSockets: 4 });
  const baseServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rpcReq = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const rpcRes = await handleJsonRpc(service, 'ses-b', rpcReq);
    const gz = gzipSync(Buffer.from(JSON.stringify(rpcRes)));
    res.writeHead(200, {
      'content-type': 'application/json',
      'content-encoding': 'gzip',
      'content-length': gz.byteLength,
    });
    res.end(gz);
  });
  await new Promise((resolve) => baseServer.listen(0, '127.0.0.1', resolve));
  const baseAddr = baseServer.address();
  const baseUrl = `http://127.0.0.1:${baseAddr.port}/mcp`;

  const warmBody = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  for (let i = 0; i < 10; i++) {
    await postJsonWire(baseUrl, warmBody, {}, agent);
  }

  const baseTimings = [];
  let baseBytes = 0;
  try {
    for (let i = 0; i < ops; i++) {
      const id = (i % 4) + 1;
      const body = JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/list' });
      const t0 = performance.now();
      const res = await postJsonWire(baseUrl, body, {}, agent);
      baseTimings.push(performance.now() - t0);
      baseBytes += res.wireBytes;
    }
  } finally {
    await new Promise((resolve) => baseServer.close(resolve));
  }

  const sessions = new Map();
  const runtime = {
    sessions: {
      getOrCreateForIdentity(id) {
        const key = `${id.actor}:${id.subject}`;
        let s = sessions.get(key);
        if (s) return { session: s, created: false };
        s = { id: `ses_${sessions.size + 1}`, ...id };
        sessions.set(key, s);
        return { session: s, created: true };
      },
      get: (id) => [...sessions.values()].find((s) => s.id === id),
      touch() {},
    },
    service,
  };
  const ingress = new McpIngressServer(
    '127.0.0.1',
    0,
    {
      async verifyRequest() {
        return {
          actor: 'oauth:gemini',
          subject: 'sub-bench',
          issuer: 'https://mcp.example.com',
          audience: 'aevra',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        };
      },
    },
    undefined,
    () => false,
    runtime,
  );
  await ingress.start();

  const optTimings = [];
  let optBytes = 0;
  let lastEtag = '';
  try {
    for (let i = 0; i < ops; i++) {
      const id = (i % 4) + 1;
      const body = JSON.stringify({
        jsonrpc: '2.0',
        id,
        method: 'tools/list',
        params: {
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientInfo': { name: 'bench', version: '1' },
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      });
      const t0 = performance.now();
      const response = await postJsonWire(
        `${ingress.url()}/mcp`,
        body,
        {
          'mcp-protocol-version': '2026-07-28',
          'mcp-method': 'tools/list',
          ...(i > 0 && i % 2 === 0 && lastEtag ? { 'if-none-match': lastEtag } : {}),
        },
        agent,
      );
      optTimings.push(performance.now() - t0);
      optBytes += response.wireBytes;
      if (response.status === 200) {
        const etag = response.headers.etag;
        if (typeof etag === 'string') lastEtag = etag;
      }
    }
    const stats = ingress.cacheStats();
    const baseP50Ms = Number(percentile(baseTimings, 0.5).toFixed(4));
    const optP50Ms = Number(Math.max(percentile(optTimings, 0.5), 0.0001).toFixed(4));
    const hitRatePct = Number((stats.hitRate * 100).toFixed(1));
    const speedupX = Number((baseP50Ms / optP50Ms).toFixed(1));
    return {
      operations: ops,
      cacheHitRatePct: hitRatePct,
      notModifiedCount: stats.notModified,
      baselineP50Ms: baseP50Ms,
      optimizedP50Ms: optP50Ms,
      p50SpeedupX: speedupX,
      baselineWireBytes: baseBytes,
      optimizedWireBytes: optBytes,
      wireBytesSaved: baseBytes - optBytes,
    };
  } finally {
    agent.destroy();
    await ingress.close();
  }
}

const promptPrefix = benchmarkPromptPrefixCache();
const readCache = benchmarkReadVersionCache();
const metadataCache = await benchmarkMetadataCache();

const report = {
  environment: { node: process.version, platform: process.platform, arch: process.arch },
  promptPrefix,
  readCache,
  metadataCache,
};
console.log(JSON.stringify(report, null, 2));

const failures = [];
if (promptPrefix.optimizedHitRatePct !== 100 || promptPrefix.gainPp < 50) {
  failures.push(`promptPrefix gate failed: ${JSON.stringify(promptPrefix)}`);
}
if (readCache.optimizedHitRatePct < 80 || readCache.gainPp < 40) {
  failures.push(`readCache gate failed: ${JSON.stringify(readCache)}`);
}
if (
  metadataCache.cacheHitRatePct < 95 ||
  metadataCache.p50SpeedupX < 3 ||
  metadataCache.wireBytesSaved <= 0
) {
  failures.push(`metadataCache gate failed: ${JSON.stringify(metadataCache)}`);
}
if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
