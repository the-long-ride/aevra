import type { IncomingMessage, ServerResponse } from 'node:http';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

const gzipAsync = promisify(gzip);
const GZIP_MIN_BYTES = 1024;
const MAX_GZIP_SLOTS = 8;
/** Default request-body cap for every MCP and OAuth route. */
export const MCP_BODY_BYTES = 1024 * 1024;
/** Extra bytes read (not stored) past the cap so the client can still receive its 413. */
const DRAIN_SLACK_BYTES = 8 * 1024 * 1024;

export function tooLarge() {
  return Object.assign(new Error('MCP request too large'), { status: 413 });
}

async function readText(req: IncomingMessage, maxBytes: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) {
      // Keep consuming without buffering, so the peer finishes its upload and reads the 413.
      if (size > maxBytes + DRAIN_SLACK_BYTES) throw tooLarge();
      continue;
    }
    chunks.push(buffer);
  }
  if (size > maxBytes) throw tooLarge();
  return { text: Buffer.concat(chunks).toString('utf8'), size };
}

/** Parses a JSON body of at most `maxBytes`; also reports the raw size read. */
export async function readJsonSized(req: IncomingMessage, maxBytes = MCP_BODY_BYTES) {
  const { text, size } = await readText(req, maxBytes);
  return { body: text ? JSON.parse(text) : {}, size };
}

export async function readJson(req: IncomingMessage, maxBytes = MCP_BODY_BYTES) {
  return (await readJsonSized(req, maxBytes)).body;
}

export async function readOAuthParams(req: IncomingMessage) {
  const { text } = await readText(req, MCP_BODY_BYTES);
  const contentType = String(req.headers['content-type'] ?? '');
  if (contentType.includes('application/json')) {
    const value = text ? JSON.parse(text) : {};
    const params = new URLSearchParams();
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        if (entry == null) continue;
        params.set(key, String(entry));
      }
    }
    return params;
  }
  return new URLSearchParams(text);
}

export function applyOAuthCors(res: ServerResponse) {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader(
    'access-control-allow-headers',
    'Authorization, Content-Type, Accept, MCP-Protocol-Version, MCP-Session-Id, Mcp-Method, Mcp-Name, If-None-Match, Last-Event-ID',
  );
  res.setHeader('access-control-expose-headers', 'WWW-Authenticate, MCP-Session-Id');
  res.setHeader('access-control-max-age', '86400');
}

export function sendJson(res: ServerResponse, status: number, value: unknown) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(value));
}

type HeaderSource = { headers: Record<string, string | string[] | undefined> };

export function acceptsGzip(req: HeaderSource): boolean {
  const raw = req.headers['accept-encoding'];
  const value = Array.isArray(raw) ? raw.join(',') : (raw ?? '');
  return value.split(',').some((part) => {
    const [name, ...params] = part.trim().split(';');
    if (name?.trim().toLowerCase() !== 'gzip') return false;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    return q === undefined || Number(q.slice(2)) > 0;
  });
}

export interface GzipResponseCacheSlot {
  key: string;
  map: Map<string, Buffer>;
}

/**
 * Sends an already-serialized JSON body. Large bodies are gzipped when the
 * client asks for it; cached compressed buffers avoid re-gzipping identical
 * metadata responses across rotating sessions. Never use this for SSE streams.
 */
export async function sendPrecompressedJsonBody(
  res: ServerResponse,
  status: number,
  body: string,
  req?: HeaderSource,
  gzipSlot?: GzipResponseCacheSlot,
): Promise<void> {
  const compress =
    req !== undefined && Buffer.byteLength(body) >= GZIP_MIN_BYTES && acceptsGzip(req);
  let payload: string | Buffer = body;
  if (compress) {
    const cached = gzipSlot?.map.get(gzipSlot.key);
    if (cached) {
      payload = cached;
    } else {
      const zipped = await gzipAsync(body);
      if (gzipSlot) {
        if (gzipSlot.map.size >= MAX_GZIP_SLOTS) {
          const oldest = gzipSlot.map.keys().next().value;
          if (oldest !== undefined) gzipSlot.map.delete(oldest);
        }
        gzipSlot.map.set(gzipSlot.key, zipped);
      }
      payload = zipped;
    }
  }
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  if (req) res.setHeader('vary', 'accept-encoding');
  if (compress) res.setHeader('content-encoding', 'gzip');
  res.end(payload);
}

export async function sendJsonBody(
  res: ServerResponse,
  status: number,
  body: string,
  req?: HeaderSource,
): Promise<void> {
  return sendPrecompressedJsonBody(res, status, body, req);
}

export function sendHtml(res: ServerResponse, status: number, html: string) {
  res.statusCode = status;
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  applyOAuthCors(res);
  res.end(html);
}

export function sendOAuthJson(res: ServerResponse, status: number, value: unknown) {
  res.setHeader('cache-control', 'no-store');
  applyOAuthCors(res);
  sendJson(res, status, value);
}

const FORWARDED_CLIENT_IP_HEADERS = ['cf-connecting-ip', 'true-client-ip', 'x-real-ip'] as const;

/**
 * Returns the peer address for rate limiting and audit.
 *
 * Forwarded client-IP headers are attacker-controlled unless a trusted proxy is
 * known to overwrite them, so they are ignored unless the caller explicitly opts
 * in. Honoring them by default let a remote client mint a fresh rate-limit bucket
 * per request and write an arbitrary origin address into the audit trail.
 * PublicGateway strips these headers on the way through regardless.
 */
export function remoteIp(req: IncomingMessage, trustForwardedClientIp = false): string {
  if (trustForwardedClientIp) {
    for (const header of FORWARDED_CLIENT_IP_HEADERS) {
      const value = req.headers[header];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
  }
  return req.socket.remoteAddress ?? 'unknown';
}

export function bearerToken(req: IncomingMessage) {
  const value = req.headers.authorization;
  if (typeof value !== 'string') return undefined;
  const match = value.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim();
}

export function htmlEscape(value: unknown) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!,
  );
}
