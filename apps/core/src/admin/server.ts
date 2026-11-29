import { existsSync, readFileSync, statSync } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import https, { type ServerOptions as HttpsServerOptions } from 'node:https';
import { isIP } from 'node:net';
import {
  guardListener,
  parseRequestTarget,
  rejectBadRequestTarget,
  applyFrameDenyHeaders,
} from '../mcp/listener-guards.js';
import { cookie, isLoopback, adminHostAllowed } from './request-guards.js';
import { KnownDevices, DEVICE_COOKIE } from './known-devices.js';
import { remoteIp } from '../mcp/http-response.js';
import type { AdminCredentialVerifier } from './admin-credentials.js';
import type { AdminBootstrapService } from './bootstrap.js';
import { secretEquals } from './bootstrap.js';
import { GATEWAY_TRUST_HEADER, ORIGINAL_TRANSPORT_HEADER } from '../gateway/public-gateway.js';
import { handleBulkAdminAction } from './bulk-actions.js';
import { buildDashboardRuntimeSnapshot } from './dashboard-runtime.js';
import { LoginThrottle, type LoginLockoutEvent } from './login-throttle.js';
import { handleAdminApi, type AdminApiContext } from './routes/api.js';
import { handleAuthRoutes } from './routes/auth-routes.js';
import { resolveStaticAsset } from './static-files.js';

function json(res: ServerResponse, status: number, value: unknown) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(value));
}

function isMutation(req: IncomingMessage) {
  return !['GET', 'HEAD', 'OPTIONS'].includes(req.method ?? 'GET');
}

function headerValue(req: IncomingMessage, name: string) {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Behind the public gateway every Admin request arrives from loopback, so the peer
 * address cannot tell clients apart. The forwarded client address is believed only
 * when the request came through the trusted gateway AND the operator declared a proxy
 * that overwrites it, and only if it parses as an address.
 */
function loginClientIp(req: IncomingMessage, trustForwarded: boolean) {
  const peer = req.socket.remoteAddress ?? 'unknown';
  if (!trustForwarded) return peer;
  const forwarded = remoteIp(req, true);
  return isIP(forwarded) ? forwarded : peer;
}

export function sameOrigin(
  req: IncomingMessage,
  url: URL,
  trustedOrigins: string[] = [],
  allowLoopbackHttpOrigin = false,
  localPeer = isLoopback(req.socket.remoteAddress),
) {
  if (!isMutation(req)) return true;
  const fetchSite = req.headers['sec-fetch-site'];
  if (typeof fetchSite === 'string' && !['same-origin', 'none'].includes(fetchSite)) {
    return false;
  }
  const origin = req.headers.origin;
  if (typeof origin !== 'string') {
    // Browsers always send Sec-Fetch-Site on a state-changing request, so a caller
    // presenting neither header is a non-browser client such as the Aevra CLI.
    // Require positive evidence rather than failing open: accept it only from a
    // loopback peer, where a cross-site attacker cannot reach us.
    return typeof fetchSite === 'string' ? true : localPeer;
  }
  let requestOrigin: string;
  try {
    requestOrigin = new URL(origin).origin;
  } catch {
    return false;
  }
  if (requestOrigin === url.origin || trustedOrigins.includes(requestOrigin)) return true;
  if (!allowLoopbackHttpOrigin) return false;
  const originUrl = new URL(requestOrigin);
  return originUrl.protocol === 'http:' && isLoopback(originUrl.hostname);
}

function staticContentType(file: string) {
  if (file.endsWith('.js') || file.endsWith('.mjs')) return 'text/javascript';
  if (file.endsWith('.css')) return 'text/css';
  if (file.endsWith('.json')) return 'application/json';
  if (file.endsWith('.svg')) return 'image/svg+xml';
  if (file.endsWith('.png')) return 'image/png';
  return 'text/html';
}

export interface AdminServerOptions {
  bootstrap?: AdminBootstrapService;
  credentialVerifier?: AdminCredentialVerifier;
  loginThrottle?: LoginThrottle;
  controlSecret?: string;
  staticDir?: string;
  api?: AdminApiContext;
  tls?: HttpsServerOptions;
  advertisedHost?: string;
  trustedOrigins?: () => string[];
  gatewayTrustSecret?: string;
  localHttpGatewayEnabled?: () => boolean;
  trustForwardedClientIp?: () => boolean;
  onLoginLockout?: (event: LoginLockoutEvent) => void;
  onSecurityWarning?: (line: string) => void;
}

export class AdminServer {
  private server?: http.Server | https.Server;
  private readonly startedAt = new Date().toISOString();
  private readonly loginThrottle: LoginThrottle;
  private lastInsecureLoginWarningAt = 0;
  private readonly devices = new KnownDevices();

  constructor(
    private host: string,
    private port: number,
    private health: () => unknown,
    private options: AdminServerOptions = {},
  ) {
    this.loginThrottle = options.loginThrottle ?? new LoginThrottle();
  }

  async start() {
    const handler = guardListener((req, res) => this.handle(req, res));
    this.server = this.options.tls
      ? https.createServer(this.options.tls, handler)
      : http.createServer(handler);
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(this.port, this.host, resolve);
    });
    const address = this.server.address();
    if (address && typeof address !== 'string') this.port = address.port;
  }

  address() {
    return this.server?.address();
  }

  url() {
    return `${this.options.tls ? 'https' : 'http'}://${this.options.advertisedHost ?? this.host}:${this.port}`;
  }

  async close() {
    if (!this.server) return;
    await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    this.server = undefined;
  }

  private adminSession(req: IncomingMessage) {
    return cookie(req, 'aevra_admin');
  }

  private isAdmin(req: IncomingMessage) {
    return this.options.bootstrap?.validateSession(this.adminSession(req)) ?? false;
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    applyFrameDenyHeaders(res);
    const url = parseRequestTarget(req.url, this.url());
    if (!url) {
      rejectBadRequestTarget(res);
      return;
    }
    const trustedOrigins = this.options.trustedOrigins?.() ?? [];
    if (
      !adminHostAllowed(req.headers.host, this.host, this.options.advertisedHost, trustedOrigins)
    ) {
      json(res, 421, { error: 'Unrecognized Host' });
      return;
    }
    const trustedGateway =
      isLoopback(req.socket.remoteAddress) &&
      secretEquals(headerValue(req, GATEWAY_TRUST_HEADER), this.options.gatewayTrustSecret ?? '');
    const localPeer = isLoopback(req.socket.remoteAddress) && !trustedGateway;
    const configuredUrl = new URL(this.url());

    if (url.pathname === '/api/health') {
      const health = this.health() as { core?: unknown; version?: unknown };
      json(res, 200, { core: health.core, version: health.version });
      return;
    }

    if (url.pathname === '/api/local/logout-all' && req.method === 'POST') {
      if (
        !secretEquals(
          req.headers['x-aevra-control'] as string | undefined,
          this.options.controlSecret ?? '',
        )
      ) {
        json(res, 401, { error: 'unauthorized' });
        return;
      }
      await this.options.bootstrap!.revokeAll();
      json(res, 200, { ok: true });
      return;
    }

    if (url.pathname.startsWith('/api/auth/') && this.options.bootstrap) {
      const originalTransport = headerValue(req, ORIGINAL_TRANSPORT_HEADER);
      const localHttpGateway =
        trustedGateway &&
        originalTransport === 'http' &&
        this.options.localHttpGatewayEnabled?.() === true;
      const browserSecure =
        (req.socket as { encrypted?: boolean }).encrypted === true &&
        (!trustedGateway || originalTransport !== 'http');
      const handled = await handleAuthRoutes(req, res, url, {
        sessions: this.options.bootstrap,
        credentialVerifier: this.options.credentialVerifier,
        loginThrottle: this.loginThrottle,
        devices: this.devices,
        deviceId: cookie(req, DEVICE_COOKIE),
        sessionId: this.adminSession(req),
        secure: browserSecure,
        allowLocalHttpPassword: localHttpGateway,
        sameOrigin: sameOrigin(req, configuredUrl, trustedOrigins, localHttpGateway, localPeer),
        clientIp: loginClientIp(
          req,
          trustedGateway && this.options.trustForwardedClientIp?.() === true,
        ),
        onInsecureLoginBlocked: () => this.warnInsecureLogin(),
        onLoginLockout: this.options.onLoginLockout,
      });
      if (handled) return;
    }

    // The extension pairs before any admin session exists, so this one route
    // is reachable unauthenticated. It stays safe because it is loopback-only
    // and still requires the single-use pairing code shown in the web UI.
    const extensionPairing =
      url.pathname === '/api/browser/pair' && req.method === 'POST' && localPeer;

    if (url.pathname.startsWith('/api/') && !extensionPairing && !this.isAdmin(req)) {
      json(res, 401, { error: 'admin session required' });
      return;
    }

    // An extension sends Origin: chrome-extension://<id> (Firefox: moz-extension://<uuid>), which can
    // never be same-origin; the loopback check above is the wall for it.
    if (
      url.pathname.startsWith('/api/') &&
      !extensionPairing &&
      !sameOrigin(req, configuredUrl, trustedOrigins, false, localPeer)
    ) {
      json(res, 403, {
        error: {
          code: 'CSRF_REJECTED',
          message: 'State-changing admin requests must be same-origin',
        },
      });
      return;
    }

    if (url.pathname === '/api/status') {
      json(res, 200, { ...(this.health() as object), startedAt: this.startedAt });
      return;
    }

    if (url.pathname === '/api/dashboard/runtime') {
      json(
        res,
        200,
        buildDashboardRuntimeSnapshot(this.options.api ?? {}, this.health(), this.startedAt),
      );
      return;
    }

    if (
      url.pathname.startsWith('/api/') &&
      this.options.api &&
      (await handleBulkAdminAction(req, res, url, this.options.api, this.adminSession(req)))
    ) {
      return;
    }

    if (
      url.pathname.startsWith('/api/') &&
      this.options.api &&
      (await handleAdminApi(req, res, url, this.options.api))
    ) {
      return;
    }

    const staticDir = this.options.staticDir;
    if (staticDir) {
      const file = resolveStaticAsset(staticDir, url.pathname);
      if (file && existsSync(file) && statSync(file).isFile()) {
        res.setHeader('content-type', staticContentType(file));
        res.end(readFileSync(file));
        return;
      }
    }

    res.statusCode = 404;
    res.end('Not Found');
  }

  private warnInsecureLogin() {
    if (Date.now() - this.lastInsecureLoginWarningAt < 60_000) return;
    this.lastInsecureLoginWarningAt = Date.now();
    for (const line of [
      '[aevra] Admin login blocked: insecure password submission.',
      '[aevra] HTTP login is allowed only in explicit Local HTTP mode from a loopback connection.',
      '[aevra] Use the local gateway or switch Local transport to HTTPS.',
    ])
      this.options.onSecurityWarning?.(line);
  }
}
