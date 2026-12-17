import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveMetadataCacheKey } from '../../../apps/core/src/mcp/response-cache.js';
import { ReadVersionCache } from '../../../apps/core/src/operations/read-version-cache.js';
import { CapabilityProfileService } from '../../../apps/core/src/policy/capabilities.js';
import { SessionManager } from '../../../apps/core/src/sessions/session-manager.js';
import { WorkspaceService } from '../../../apps/core/src/workspaces/workspace-service.js';
import { AevraDatabase } from '../../store/src/database.js';
import { SessionRepository } from '../../store/src/sessions.js';
import { WorkspaceRepository } from '../../store/src/workspaces.js';
import { bundledCodeModeRunner } from '../src/code-mode-package.js';
import { handleJsonRpc } from '../src/register.js';
import { McpToolService } from '../src/service.js';
import type { ConnectorProfile } from '../src/tool-groups.js';

const realRunner = bundledCodeModeRunner();
if (process.env.AEVRA_REQUIRE_CODE_MODE_TESTS === '1')
  assert.ok(realRunner, 'Expected a verified packaged Code Mode runtime');

test('Code Mode gates discovery and calls on the live admin switch and authenticated session', async (ctx) => {
  if (!realRunner) return ctx.skip('No packaged sandbox in this local install');
  const db = AevraDatabase.open(':memory:');
  try {
    const workspaces = new WorkspaceService(new WorkspaceRepository(db.raw()));
    const profiles = new CapabilityProfileService(db.raw());
    const sessions = new SessionManager(new SessionRepository(db.raw()), profiles);
    const session = sessions.create({
      actor: 'test',
      subject: 'test',
      issuer: 'test',
      audience: 'test',
      expiresAt: new Date(Date.now() + 30_000).toISOString(),
    });
    let codeModeEnabled: unknown;
    const service = new McpToolService(
      sessions,
      workspaces,
      { execute: async () => assert.fail('Code Mode cannot invoke the worker') },
      new ReadVersionCache(),
      undefined,
      {
        settings: {
          get: (key, fallback) =>
            key === 'execution.settings' ? ({ codeModeEnabled } as typeof fallback) : fallback,
        },
      },
    );
    const list = async (profile?: ConnectorProfile) => {
      const response: any = await handleJsonRpc(
        service,
        session.id,
        { method: 'tools/list' },
        undefined,
        { profile },
      );
      return response.result.tools.map(({ name }: { name: string }) => name);
    };
    const call = async (profile?: ConnectorProfile, id = session.id) => {
      const response: any = await handleJsonRpc(
        service,
        id,
        {
          method: 'tools/call',
          params: {
            name: 'code_mode',
            arguments: { code: 'const s = await tools.aevra_status({});\nreturn s;' },
          },
        },
        undefined,
        { profile },
      );
      return response.result;
    };
    const key = () =>
      resolveMetadataCacheKey({
        mode: 'modern',
        method: 'tools/list',
        protocolVersion: '2025-11-25',
        actor: session.actor,
        service,
      });
    const off = await list();
    const offKey = await key();
    assert.ok(!off.includes('code_mode'));
    assert.ok(off.includes('aevra_status'));
    assert.equal((await call({ enabledTools: ['code_mode'] })).isError, true);
    codeModeEnabled = 'true';
    assert.ok(!(await list()).includes('code_mode'));
    codeModeEnabled = true;
    assert.notEqual(await key(), offKey);
    assert.equal((await list()).filter((name: string) => name === 'code_mode').length, 1);
    assert.ok((await list()).includes('code_mode_search'));
    assert.deepEqual((await call()).structuredContent, {
      result: { ready: true, workspaceCount: 0 },
    });
    const disabled: ConnectorProfile = { disabledTools: ['code_mode'] };
    assert.ok(!(await list(disabled)).includes('code_mode'));
    assert.equal((await call(disabled)).isError, true);
    assert.match((await call(undefined, 'unknown')).content[0].text, /UNAUTHORIZED/);
    codeModeEnabled = false;
    assert.equal(await key(), offKey);
    assert.deepEqual(await list(), off);
  } finally {
    db.close();
  }
});

test('Code Mode summarizes only active leases for the authenticated session and never changes grants', async (ctx) => {
  if (!realRunner) return ctx.skip('No packaged sandbox in this local install');
  const now = Date.parse('2026-12-09T07:00:00Z');
  const db = AevraDatabase.open(':memory:');
  try {
    const repo = new SessionRepository(db.raw());
    const workspaces = new WorkspaceService(new WorkspaceRepository(db.raw()));
    const profiles = new CapabilityProfileService(db.raw());
    const sessions = new SessionManager(repo, profiles, 30 * 60_000, { now: () => new Date(now) });
    const identity = {
      actor: 'oauth:person',
      subject: 'test-subject',
      issuer: 'test-issuer',
      audience: 'test-audience',
      expiresAt: new Date(now + 60_000).toISOString(),
    };
    const mine = sessions.create(identity);
    const other = sessions.create({ ...identity, subject: 'other-subject' });
    const lease = (
      id: string,
      sessionId: string,
      actor: string,
      expiresInMs: number,
      read = false,
    ) => ({
      id,
      sessionId,
      actor,
      workspaceId: 'private-workspace-' + id,
      expiresAt: new Date(now + expiresInMs).toISOString(),
      capabilities: read ? ['files.read' as const] : [],
    });
    sessions.applyLease(lease('own-near', mine.id, mine.actor, 60_000, true));
    sessions.applyLease(lease('own-later', mine.id, mine.actor, 900_000));
    sessions.applyLease(lease('own-expired', mine.id, mine.actor, -1));
    sessions.applyLease(lease('other-actor', mine.id, 'oauth:other', 60_000, true));
    sessions.applyLease(lease('other-session', other.id, mine.actor, 120_000, true));
    repo.listRememberedWorkspaceGrants = () => assert.fail('Code Mode must not restore grants');
    repo.revokeLease = () => assert.fail('Code Mode must not revoke grants');
    sessions.touch = () => assert.fail('Code Mode must not extend grants');
    const service = new McpToolService(
      sessions,
      workspaces,
      { execute: async () => assert.fail('Code Mode must not call the worker') },
      new ReadVersionCache(),
      undefined,
      {
        settings: {
          get: (key, value) =>
            key === 'execution.settings' ? ({ codeModeEnabled: true } as typeof value) : value,
        },
      },
    );
    const call = async (id: string, code: string, profile?: ConnectorProfile) => {
      const response: any = await handleJsonRpc(
        service,
        id,
        {
          method: 'tools/call',
          params: { name: 'code_mode', arguments: { code } },
        },
        undefined,
        { profile },
      );
      return response.result;
    };
    const intro =
      'const status = await tools.aevra_status({});\nconst access = await tools.workspace_lease_summary({});';
    assert.deepEqual(
      (
        await call(
          mine.id,
          'const access = await tools.workspace_lease_summary({}); if (access.fileReadGrantCount !== 1) return false; const status = await tools.aevra_status({}); return [status, access];',
        )
      ).structuredContent,
      {
        result: [
          { ready: true, workspaceCount: 2 },
          {
            workspaceCount: 2,
            selection: 'multiple',
            fileReadGrantCount: 1,
            fileReadToolVisible: true,
          },
        ],
      },
    );
    assert.deepEqual((await call(other.id, intro + '\nreturn access;')).structuredContent, {
      result: {
        workspaceCount: 1,
        selection: 'single',
        fileReadGrantCount: 1,
        fileReadToolVisible: true,
      },
    });
    assert.equal((await call(mine.id, intro + '\nreturn access.workspaceIds;')).isError, true);
    assert.deepEqual(
      (
        await call(mine.id, intro + '\nreturn access.fileReadToolVisible;', {
          disabledTools: ['file_read_many'],
        })
      ).structuredContent,
      { result: false },
    );
    const targeted =
      'const access = await tools.workspace_lease_summary({"sessionId":"other"});\nreturn access;';
    assert.equal((await call(mine.id, targeted)).isError, true);
    sessions.applyLease(lease('own-near', mine.id, mine.actor, -1));
    assert.deepEqual(
      (
        await call(
          mine.id,
          intro +
            '\nreturn [access.selection, access.fileReadGrantCount, access.fileReadToolVisible];',
        )
      ).structuredContent,
      {
        result: ['single', 0, true],
      },
    );
  } finally {
    db.close();
  }
});
