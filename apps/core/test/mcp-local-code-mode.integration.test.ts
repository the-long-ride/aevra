import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { bundledCodeModeRunner } from '../../../packages/mcp-tools/src/code-mode-package.js';
import { loadCoreConfig } from '../src/config.js';
import { createCoreRuntime } from '../src/runtime.js';
import { ensureLocalTls } from '../src/tls/local-tls.js';
import { loginCookie } from './admin-session-fixture.js';

function send(
  url: string,
  method: string,
  headers: Record<string, string>,
  body?: unknown,
): Promise<{ status: number; sessionId?: string; json: any }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method,
        rejectUnauthorized: false,
        headers: { 'content-type': 'application/json', ...headers },
      },
      async (res) => {
        try {
          const chunks: Buffer[] = [];
          for await (const chunk of res) chunks.push(Buffer.from(chunk));
          const data = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode ?? 0,
            sessionId: String(res.headers['mcp-session-id'] ?? ''),
            json: res.headers['content-type']?.includes('application/json')
              ? JSON.parse(data)
              : undefined,
          });
        } catch (error) {
          reject(error);
        }
      },
    );
    req.once('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

test('authenticated MCP exposes and runs the packaged Code Mode only while allowed', async (t) => {
  const runner = bundledCodeModeRunner();
  if (process.env.AEVRA_REQUIRE_CODE_MODE_TESTS === '1') assert.ok(runner);
  if (!runner) return t.skip('No packaged Code Mode runner');
  const stateDir = mkdtempSync(path.join(os.tmpdir(), 'aevra-code-mode-ingress-'));
  const username = 'admin';
  const password = 'local test password';
  const runtime = await createCoreRuntime(
    {
      ...loadCoreConfig({
        AEVRA_STATE_DIR: stateDir,
        AEVRA_USERNAME: username,
        AEVRA_PASSWORD: password,
      }),
      publicPort: 0,
      adminPort: 0,
      mcpPort: 0,
      browserPort: 0,
    },
    {
      ensureTls: (config) => ensureLocalTls(config.stateDir, { trust: false }),
      worker: {
        async start() {
          return {
            async execute() {
              assert.fail('Code Mode must not invoke the execution worker');
            },
            async health() {
              return { ready: true, pid: 1 };
            },
            async close() {},
          };
        },
        async close() {},
      },
    },
  );
  try {
    await runtime.start();
    const cookie = await loginCookie(runtime.adminUrl, username, password);
    const admin = (method: string, route: string, body?: unknown) =>
      send(runtime.adminUrl + route, method, { cookie, origin: runtime.adminUrl }, body);

    const connector = await admin('POST', '/api/connectors', { name: 'local-code-mode' });
    assert.equal(connector.status, 201);
    const auth = { authorization: `Bearer ${connector.json.token}` };
    let id = 0;
    const mcp = (headers: Record<string, string>, method: string, params = {}) =>
      send(runtime.mcpUrl + '/mcp', 'POST', headers, { jsonrpc: '2.0', id: ++id, method, params });
    const init = await mcp(auth, 'initialize', { protocolVersion: '2025-06-18' });
    assert.equal(init.status, 200);
    assert.ok(init.sessionId);
    const session = { ...auth, 'mcp-session-id': init.sessionId };

    const catalog = async () => {
      const reply = await mcp(session, 'tools/list');
      assert.equal(reply.status, 200);
      const names: string[] = reply.json.result.tools.map(({ name }: { name: string }) => name);
      assert.ok(names.includes('aevra_status'));
      return names.filter((name) => name === 'code_mode' || name === 'code_mode_search').sort();
    };
    const call = async (name: string, args = {}) => {
      const reply = await mcp(session, 'tools/call', { name, arguments: args });
      assert.equal(reply.status, 200);
      return reply.json.result;
    };
    const argumentsForStatus = { code: 'return await tools.aevra_status({});' };
    const error = (result: any) => {
      assert.equal(result.isError, true, JSON.stringify(result));
      return JSON.parse(result.content[0].text).error;
    };
    const setOptIn = async (enabled: boolean) => {
      const reply = await admin('PATCH', '/api/execution-settings', { codeModeEnabled: enabled });
      assert.equal(reply.status, 200);
      assert.equal(reply.json.value.codeModeEnabled, enabled);
    };

    assert.deepEqual(await catalog(), []);
    assert.equal(error(await call('code_mode', argumentsForStatus)).code, 'TOOL_DISABLED');
    await setOptIn(true);

    const status = await call('code_mode', argumentsForStatus);
    assert.deepEqual(
      status.structuredContent,
      { result: { ready: true, workspaceCount: 0 } },
      JSON.stringify(status),
    );
    assert.deepEqual(await catalog(), ['code_mode', 'code_mode_search']);
    const search = await call('code_mode_search', { query: 'aevra_status' });
    assert.notEqual(search.isError, true, JSON.stringify(search));
    assert.match(JSON.stringify(search), /aevra_status/);

    const anonymous = await mcp({ 'mcp-session-id': init.sessionId }, 'tools/call', {
      name: 'code_mode',
      arguments: argumentsForStatus,
    });
    assert.equal(anonymous.status, 401);

    const profile = async (disabledTools: string[]) => {
      const reply = await admin('PUT', '/api/connector-profiles/connector%3Alocal-code-mode', {
        disabledTools,
      });
      assert.equal(reply.status, 200);
    };
    await profile(['code_mode']);
    assert.deepEqual(await catalog(), []);
    assert.deepEqual(error(await call('code_mode', argumentsForStatus)), {
      code: 'TOOL_DISABLED',
      message: 'Tool code_mode is turned off for this connector.',
    });
    await profile([]);

    await setOptIn(false);
    assert.deepEqual(await catalog(), []);
    assert.deepEqual(error(await call('code_mode', argumentsForStatus)), {
      code: 'TOOL_DISABLED',
      message: 'Local Code Mode is off for this connection.',
    });
  } finally {
    await runtime.close();
    rmSync(stateDir, { recursive: true, force: true });
  }
});
