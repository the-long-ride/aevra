import assert from 'node:assert/strict';
import test from 'node:test';
import { workspaceAccessReader } from '../src/sessions/workspace-access-preview.js';
import type { SecuritySession, WorkspaceLease } from '../src/sessions/session-types.js';

test('renewal leaves read view stable; same-count replacement and expiry change the private revision', () => {
  let now = Date.now();
  const session: SecuritySession = {
    id: 'test',
    actor: 'test',
    subject: 'test',
    createdAt: '',
    lastActivityAt: '',
  };
  const lease: WorkspaceLease = {
    id: 'active',
    sessionId: session.id,
    actor: session.actor,
    workspaceId: 'one',
    expiresAt: new Date(now + 1_000).toISOString(),
    capabilities: ['files.read'],
  };
  const active = new Map([[lease.id, lease]]);
  const read = workspaceAccessReader(new Map([[session.id, session]]), active, () => now);
  const before = read(session.id)!;
  lease.expiresAt = new Date(now + 2_000).toISOString();
  assert.deepEqual(read(session.id), before);
  lease.workspaceId = 'two';
  const replaced = read(session.id)!;
  assert.equal(replaced.workspaceCount, before.workspaceCount);
  assert.notEqual(replaced.revision, before.revision);
  now += 3_000;
  assert.equal(read(session.id)!.workspaceCount, 0);
  assert.notEqual(read(session.id)!.revision, replaced.revision);
});
