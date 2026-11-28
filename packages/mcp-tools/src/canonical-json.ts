/** Lexicographic code-unit ordering independent of host locale. */
export function compareOrdinal(left: unknown, right: unknown): number {
  const a = String(left ?? '');
  const b = String(right ?? '');
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Recursively clones plain objects with keys sorted ordinally so JSON
 * serialization is byte-stable across reconnects and dynamic registrations,
 * preserving LLM prompt-prefix KV caches.
 */
export function canonicalizeValue<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item)) as T;
  }
  if (typeof value !== 'object' || value === null) return value;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort(compareOrdinal)) {
    const entry = (value as Record<string, unknown>)[key];
    if (entry !== undefined) out[key] = canonicalizeValue(entry);
  }
  return out as T;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}
