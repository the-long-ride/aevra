import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { canonicalJson } from '../../../../packages/mcp-tools/src/canonical-json.js';
import type { ConnectorProfile } from '../../../../packages/mcp-tools/src/tool-groups.js';
import { serviceDisabledTools } from '../../../../packages/mcp-tools/src/tool-switches.js';
import { sendPrecompressedJsonBody } from './http-response.js';

const CACHEABLE_METADATA_METHODS = new Set(['tools/list', 'prompts/list', 'server/discover']);

export interface CachedMcpEntry {
  key: string;
  result: unknown;
  resultJson: string;
  etag: string;
  storedAt: number;
  gzipById: Map<string, Buffer>;
}

export interface McpResponseCacheStats {
  hits: number;
  misses: number;
  notModified: number;
  evictions: number;
  bytesSaved: number;
  entries: number;
  hitRate: number;
}

function isCacheableMetadataMethod(method: unknown): boolean {
  return typeof method === 'string' && CACHEABLE_METADATA_METHODS.has(method);
}

export function etagMatchesRequest(req: IncomingMessage, etag: string): boolean {
  const raw = req.headers['if-none-match'];
  if (typeof raw !== 'string' || !raw.trim()) return false;
  const normalize = (tag: string) => tag.trim().replace(/^W\//i, '');
  const target = normalize(etag);
  return raw.split(',').some((part) => {
    const candidate = part.trim();
    return candidate === '*' || normalize(candidate) === target;
  });
}

export async function resolveMetadataCacheKey(input: {
  mode: 'legacy' | 'modern';
  method: string;
  protocolVersion: string;
  actor: string;
  profile?: ConnectorProfile;
  service?: any;
  issuer?: string;
  connectNotice?: string | null;
}): Promise<string | null> {
  if (!isCacheableMetadataMethod(input.method)) return null;
  if (input.method === 'server/discover') {
    return canonicalJson({
      m: input.mode,
      method: input.method,
      v: input.protocolVersion,
      actor: input.actor,
      issuer: input.issuer ?? '',
      notice: input.connectNotice ?? '',
    });
  }
  const hasUpstreamFn = typeof input.service?.upstreamToolDefinitions === 'function';
  const hasPromptsFn = typeof input.service?.promptsList === 'function';
  const hasFingerprint = typeof input.service?.upstreamCatalogFingerprint === 'function';
  if (input.method === 'tools/list' && hasUpstreamFn && !hasFingerprint) return null;
  if (input.method === 'prompts/list' && hasPromptsFn && !hasFingerprint) return null;
  if (hasFingerprint) {
    await input.service.reconcileUpstreams?.();
  }
  const upstreamFp = hasFingerprint ? String(input.service.upstreamCatalogFingerprint()) : 'none';
  return canonicalJson({
    m: input.mode,
    method: input.method,
    v: input.protocolVersion,
    actor: input.actor,
    profile: input.profile ?? {},
    disabled: [...serviceDisabledTools(input.service)].sort(),
    codeMode: input.method === 'tools/list' && input.service?.localCodeMode?.enabled() === true,
    upstream: upstreamFp,
  });
}

export function buildCachedResponseBody(entry: CachedMcpEntry, id: unknown): string {
  return `{"jsonrpc":"2.0","id":${JSON.stringify(id ?? null)},"result":${entry.resultJson}}`;
}

export function estimatedTokens(bytes: number): number {
  return Math.ceil(bytes / 4);
}

/** Delivers a cached JSON-RPC metadata entry with ETag/304 negotiation and memoized gzip. */
export async function sendCachedJsonRpcResponse(
  req: IncomingMessage,
  res: ServerResponse,
  cache: McpResponseCache,
  entry: CachedMcpEntry,
  id: unknown,
  onDelivered?: (text: string, notModifiedBytes?: number) => void,
): Promise<void> {
  res.setHeader('etag', entry.etag);
  res.setHeader('cache-control', 'private, max-age=60');
  if (etagMatchesRequest(req, entry.etag)) {
    const savedBytes = Buffer.byteLength(entry.resultJson);
    cache.recordNotModified(savedBytes);
    onDelivered?.('', savedBytes);
    res.statusCode = 304;
    res.end();
    return;
  }
  const text = buildCachedResponseBody(entry, id);
  onDelivered?.(text);
  await sendPrecompressedJsonBody(res, 200, text, req, {
    key: JSON.stringify(id ?? null),
    map: entry.gzipById,
  });
}

export class McpResponseCache {
  private readonly items = new Map<string, CachedMcpEntry>();
  private hits = 0;
  private misses = 0;
  private notModified = 0;
  private evictions = 0;
  private bytesSaved = 0;

  constructor(
    private readonly maxEntries = 128,
    private readonly ttlMs = 60_000,
    private readonly now: () => number = () => Date.now(),
  ) {}

  get(key: string): CachedMcpEntry | null {
    const entry = this.items.get(key);
    if (!entry) {
      this.misses += 1;
      return null;
    }
    if (this.now() - entry.storedAt > this.ttlMs) {
      this.items.delete(key);
      this.misses += 1;
      return null;
    }
    this.items.delete(key);
    this.items.set(key, entry);
    this.hits += 1;
    this.bytesSaved += Buffer.byteLength(entry.resultJson);
    return entry;
  }

  set(key: string, result: unknown): CachedMcpEntry {
    const resultJson = canonicalJson(result);
    const digest = createHash('sha256').update(resultJson).digest('base64url').slice(0, 22);
    const entry: CachedMcpEntry = {
      key,
      result,
      resultJson,
      etag: `W/"${digest}"`,
      storedAt: this.now(),
      gzipById: new Map(),
    };
    this.items.delete(key);
    this.items.set(key, entry);
    while (this.items.size > this.maxEntries) {
      const oldest = this.items.keys().next().value;
      if (oldest === undefined) break;
      this.items.delete(oldest);
      this.evictions += 1;
    }
    return entry;
  }

  recordNotModified(savedBytes: number): void {
    this.notModified += 1;
    this.bytesSaved += savedBytes;
  }

  invalidate(): void {
    this.items.clear();
  }

  stats(): McpResponseCacheStats {
    const total = this.hits + this.misses;
    return {
      hits: this.hits,
      misses: this.misses,
      notModified: this.notModified,
      evictions: this.evictions,
      bytesSaved: this.bytesSaved,
      entries: this.items.size,
      hitRate: total ? this.hits / total : 0,
    };
  }
}
