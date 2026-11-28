export interface ReadSnapshot {
  sessionId: string;
  workspaceId: string;
  path: string;
  hash: string;
  content: string;
  storedAt: number;
  scopeKey?: string;
}

export interface ReadCacheStats {
  hits: number;
  crossSessionHits: number;
  misses: number;
  evictions: number;
  entries: number;
  hitRate: number;
}

/**
 * Isolates cross-session read cache reuse strictly to the same authenticated
 * connection (subject + actor), preventing leakage across distinct grants.
 */
export function readScopeKey(
  identity:
    | { connectionKind?: string; actor: string; subject: string; connectionId?: string }
    | null
    | undefined,
): string | undefined {
  if (!identity) return undefined;
  const kind = identity.connectionKind ?? (identity.connectionId ? 'oauth' : 'session');
  return `${kind}\0${identity.connectionId ?? identity.subject}\0${identity.actor}`;
}

export class ReadVersionCache {
  private items = new Map<string, ReadSnapshot>();
  private scopedIndex = new Map<string, string>();
  private hits = 0;
  private crossSessionHits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(private maxEntries = 256) {}

  private key(s: string, w: string, p: string, h: string) {
    return `${s}\0${w}\0${p}\0${h}`;
  }

  private scopeKeyFor(scopeKey: string, w: string, p: string, h: string) {
    return `${scopeKey}\0${w}\0${p}\0${h}`;
  }

  private evictKey(primaryKey: string) {
    const existing = this.items.get(primaryKey);
    if (!existing) return;
    this.items.delete(primaryKey);
    if (existing.scopeKey) {
      const idx = this.scopeKeyFor(
        existing.scopeKey,
        existing.workspaceId,
        existing.path,
        existing.hash,
      );
      if (this.scopedIndex.get(idx) === primaryKey) {
        this.scopedIndex.delete(idx);
      }
    }
  }

  private promote(primaryKey: string, item: ReadSnapshot): ReadSnapshot {
    this.items.delete(primaryKey);
    this.items.set(primaryKey, item);
    return item;
  }

  put(item: ReadSnapshot) {
    const primary = this.key(item.sessionId, item.workspaceId, item.path, item.hash);
    this.evictKey(primary);
    this.items.set(primary, item);
    if (item.scopeKey) {
      this.scopedIndex.set(
        this.scopeKeyFor(item.scopeKey, item.workspaceId, item.path, item.hash),
        primary,
      );
    }
    while (this.items.size > this.maxEntries) {
      const oldest = this.items.keys().next().value;
      if (oldest === undefined) break;
      this.evictKey(oldest);
      this.evictions += 1;
    }
  }

  get(sessionId: string, workspaceId: string, path: string, hash: string, scopeKey?: string) {
    const primary = this.key(sessionId, workspaceId, path, hash);
    const direct = this.items.get(primary);
    if (direct) {
      this.hits += 1;
      return this.promote(primary, direct);
    }
    if (scopeKey) {
      const indexed = this.scopedIndex.get(this.scopeKeyFor(scopeKey, workspaceId, path, hash));
      if (indexed) {
        const shared = this.items.get(indexed);
        if (
          shared &&
          shared.scopeKey === scopeKey &&
          shared.workspaceId === workspaceId &&
          shared.path === path &&
          shared.hash === hash
        ) {
          this.hits += 1;
          this.crossSessionHits += 1;
          return this.promote(indexed, shared);
        }
      }
    }
    this.misses += 1;
    return null;
  }

  invalidatePath(workspaceId: string, path: string) {
    for (const [k, v] of [...this.items]) {
      if (v.workspaceId === workspaceId && v.path === path) this.evictKey(k);
    }
  }

  clearSession(sessionId: string) {
    for (const [k, v] of [...this.items]) {
      if (v.sessionId === sessionId) this.evictKey(k);
    }
  }

  clearScope(scopeKey: string) {
    for (const [k, v] of [...this.items]) {
      if (v.scopeKey === scopeKey) this.evictKey(k);
    }
  }

  stats(): ReadCacheStats {
    const total = this.hits + this.misses;
    return {
      hits: this.hits,
      crossSessionHits: this.crossSessionHits,
      misses: this.misses,
      evictions: this.evictions,
      entries: this.items.size,
      hitRate: total ? this.hits / total : 0,
    };
  }
}
