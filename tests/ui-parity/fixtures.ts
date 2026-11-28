import type { Page } from '@playwright/test';

export const ADMIN_SURFACES = [{ name: 'React', path: '/' }] as const;

interface FixtureOptions {
  /** Defaults to seen so the first-launch welcome modal stays out of other flows. */
  welcomeSeen?: boolean;
  tunnelTools?: unknown;
  approvals?: unknown[];
  oauth?: unknown[];
  permissions?: unknown[];
  sessions?: unknown[];
  adminSessions?: unknown[];
  processes?: unknown[];
  changes?: unknown[];
  mounts?: unknown[];
  dashboardDelayMs?: number;
}

function dashboardSnapshot() {
  return {
    status: { version: '0.1.0' },
    uptimeSeconds: 120,
    pending: { total: 0 },
    stats: {
      sessions: 1,
      workspaceLeases: 1,
      processes: 1,
      openChanges: 1,
      toolCalls: 4,
      avgToolLatencyMs: 12,
      connectors: 1,
    },
    metrics: [{ tool: 'file_read', calls: 4, avgMs: 12, totalMs: 48 }],
    activeConnections: [
      {
        client: 'ChatGPT',
        authType: 'OAuth',
        workspace: 'Aevra',
        status: 'active',
        capabilities: ['files.read'],
        lastActivityAt: '2026-08-19T00:00:00Z',
      },
    ],
    connectors: [
      {
        id: 'connector-1',
        name: 'Static client',
        createdAt: '2026-08-19T00:00:00Z',
        lastUsedAt: '2026-08-19T00:00:00Z',
      },
    ],
  };
}

export async function installAdminApi(page: Page, options: FixtureOptions = {}) {
  const completed = options.welcomeSeen ?? true;
  const routes = new Map<string, unknown>([
    [
      '/api/status',
      {
        version: '0.1.0',
        core: 'running',
        worker: 'ready',
        mcp: 'ready',
        tunnel: 'configured',
        tunnelReachable: true,
        safeMode: false,
      },
    ],
    ['/api/auth/session', { authenticated: true }],
    ['/api/approvals', options.approvals ?? []],
    ['/api/oauth/requests', options.oauth ?? []],
    [
      '/api/onboarding',
      {
        completed,
        completedSections: completed ? ['welcome'] : [],
      },
    ],
    [
      '/api/system/tunnel-tools',
      options.tunnelTools ?? {
        cloudflared: { available: true, version: '2026.5.2' },
        ngrok: { available: true, version: '3.22.1' },
        recommended: 'cloudflared',
      },
    ],
    [
      '/api/cloudflare/status',
      {
        found: true,
        authenticated: true,
        hostname: 'aevra.example.com',
        tunnelId: 'tunnel-1',
        ownership: 'managed',
      },
    ],
    [
      '/api/exposure/status',
      {
        provider: 'cloudflare',
        state: 'ready',
        localGatewayUrl: 'https://127.0.0.1:47830',
        publicUrl: 'https://aevra.example.com',
        config: {
          provider: 'cloudflare',
          publicUrl: 'https://aevra.example.com',
          cloudflare: {
            hostname: 'aevra.example.com',
            tunnelId: 'tunnel-1',
            ownership: 'managed',
            authMode: 'oauth',
          },
        },
        oauth: {
          issuer: 'https://aevra.example.com',
          resource: 'https://aevra.example.com/mcp',
        },
      },
    ],
    ['/api/workspaces', [{ id: 'ws-1', name: 'Aevra', hostRoot: '/repo' }]],
    ['/api/workspaces/ws-1/mounts', options.mounts ?? []],
    ['/api/dashboard/runtime', dashboardSnapshot()],
    [
      '/api/browser/policy',
      {
        loopbackClass: 'SENSITIVE',
        blockedHosts: [],
        sensitiveHosts: [],
        aevraPorts: [47830, 47831, 47832, 47833],
      },
    ],
    [
      '/api/usage/tokens?range=24h',
      {
        estimator: 'heuristic-v1',
        range: '24h',
        granularity: 'hour',
        totals: {
          calls: 0,
          errors: 0,
          inputTokens: 0,
          outputTokens: 0,
          savedTokens: 0,
          avgDurationMs: 0,
        },
        today: {
          calls: 0,
          errors: 0,
          inputTokens: 0,
          outputTokens: 0,
          savedTokens: 0,
          avgDurationMs: 0,
        },
        topToolToday: null,
        series: [],
        byTool: [],
        byConnector: [],
      },
    ],
    [
      '/api/connector-profiles',
      {
        groups: [
          'files',
          'commands',
          'git',
          'changes',
          'skills',
          'browser',
          'desktop',
          'control',
          'upstream',
        ],
        groupTokens: {
          core: 3200,
          files: 1700,
          commands: 3000,
          git: 900,
          changes: 350,
          skills: 600,
          browser: 2500,
          desktop: 2200,
          control: 650,
          upstream: 0,
        },
        entries: [],
      },
    ],
    ['/api/permissions', options.permissions ?? []],
    ['/api/admin-sessions', options.adminSessions ?? []],
    ['/api/sessions', options.sessions ?? []],
    ['/api/processes', options.processes ?? []],
    ['/api/changes', options.changes ?? []],
    ['/api/audit/verify', { valid: true }],
    ['/api/audit/export?format=json', []],
    ['/api/settings', {}],
    ['/api/policy/command-families', {}],
    ['/api/policy/yolo', { mode: 'workspace', risk: 'prevent-high-risk' }],
    ['/api/policy/network-rules', []],
    [
      '/api/execution-settings',
      { sandboxBackend: 'auto', cachePolicy: 'workspace', workspaceDrainMs: 60000 },
    ],
    ['/api/environment-profiles', []],
    ['/api/secret-references', []],
    ['/api/hooks', []],
    [
      '/api/config/export',
      {
        version: 1,
        portable: false,
        workspaces: [{ id: 'ws-1', name: 'Aevra', hostRoot: '/repo' }],
        mounts: [],
        rules: [],
        profiles: [],
        environmentProfiles: [],
      },
    ],
    ['/api/config/import-preview', { adds: 0, changes: 0, pathRemaps: 0, secretReconnects: 0 }],
    ['/api/config/import', { ok: true, workspaces: 0, mounts: 0, rules: 0 }],
    [
      '/api/power/keep-awake',
      {
        mode: 'remote-connections',
        active: false,
        supported: true,
        platform: 'linux',
        reason: 'No remote connections or managed processes active.',
        remoteConnections: 0,
        managedProcesses: 0,
      },
    ],
    [
      '/api/guide',
      [
        { slug: 'quick-start', title: 'Quick Start', file: '00-quick-start.md' },
        {
          slug: 'safe-command-matchers',
          title: 'Safe Command Matchers',
          file: '16-safe-command-matchers.md',
        },
      ],
    ],
  ]);

  await page.route('https://registry.npmjs.org/**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ version: '0.1.0' }),
    });
  });

  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const key = `${url.pathname}${url.search}`;
    if (request.method() !== 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          result: { hostname: 'aevra.example.com' },
          token: 'secret-once',
        }),
      });
      return;
    }

    if (key === '/api/dashboard/runtime' && options.dashboardDelayMs) {
      await new Promise((resolve) => setTimeout(resolve, options.dashboardDelayMs));
    }

    const value = routes.get(key);
    await route.fulfill({
      status: value === undefined ? 404 : 200,
      contentType: 'application/json',
      body: JSON.stringify(value ?? { error: { message: `Unmocked GET ${key}` } }),
    });
  });
}
