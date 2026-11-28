import type http from 'node:http';
import type https from 'node:https';
import type { ServerResponse } from 'node:http';
import { applyOAuthCors, sendJson } from './http-response.js';

/** Proxy-friendly keep-alive and request timeouts (above typical 60s edge idle windows). */
export function configureMcpHttpTimeouts(server: http.Server | https.Server): void {
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 70_000;
  server.requestTimeout = 10 * 60_000;
}

export function isJsonRpcNotification(body: any): boolean {
  return (
    (body?.id === undefined || body?.id === null) &&
    String(body?.method ?? '').startsWith('notifications/')
  );
}

export function sendAcceptedNotification(res: ServerResponse): void {
  res.statusCode = 202;
  res.setHeader('cache-control', 'no-store');
  res.end();
}

export function sendMethodNotAllowed(res: ServerResponse): void {
  applyOAuthCors(res);
  res.setHeader('allow', 'POST, DELETE, OPTIONS');
  sendJson(res, 405, { error: 'method not allowed' });
}
