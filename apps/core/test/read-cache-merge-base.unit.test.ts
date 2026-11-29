import assert from 'node:assert/strict';
import test from 'node:test';
import { OperationService } from '../src/operations/operation-service.js';
import { ReadVersionCache } from '../src/operations/read-version-cache.js';

function fixture(sensitivity?: string) {
  const reads = new ReadVersionCache(32);
  let content = 'one\ntwo\nthree';
  let version = 1;
  const hashOf = (text: string) => `h:${text}`;
  const worker = {
    execute: async ({ operation }: any) => {
      if (operation.kind === 'file.read') {
        return {
          ok: true,
          value: {
            path: '/a.txt',
            content,
            hash: hashOf(content),
            ...(sensitivity ? { sensitivity } : {}),
          },
        };
      }
      if (operation.kind === 'file.write') {
        content = operation.content;
        version += 1;
        return { ok: true, value: { path: '/a.txt', hash: hashOf(content), version } };
      }
      return { ok: true, value: {} };
    },
  } as any;
  const sessions = {
    activeLease: () => ({ workspaceId: 'w1', capabilities: ['files.write'] }),
  } as any;
  const service = new OperationService(
    sessions,
    { capabilityRoots: () => [] } as any,
    worker,
    { put() {}, updateState() {} } as any,
    { append() {} } as any,
    reads,
    { acquire: async () => ({ release() {} }) } as any,
  );
  service.attachChangeService({
    snapshot: async () => ({ changeSet: { id: 'cs1' }, snapshotPath: 'snap' }),
    recordMutation: async () => {},
  } as any);
  return { service, reads, hashOf, current: () => content };
}

test("another session's write keeps the stale base so a non-conflicting write auto-merges", async () => {
  const fx = fixture();
  const base = 'one\ntwo\nthree';
  // Session A read the file at its first version.
  fx.reads.put({
    sessionId: 'ses-a',
    workspaceId: 'w1',
    path: '/a.txt',
    hash: fx.hashOf(base),
    content: base,
    storedAt: Date.now(),
  });

  // Session B writes a change on another line.
  await fx.service.write('ses-b', {
    path: '/a.txt',
    content: 'ONE\ntwo\nthree',
    expectedHash: fx.hashOf(base),
  });
  assert.equal(fx.current(), 'ONE\ntwo\nthree');

  // Session A writes with its stale hash; the old snapshot must still be available.
  await fx.service.write('ses-a', {
    path: '/a.txt',
    content: 'one\ntwo\nTHREE',
    expectedHash: fx.hashOf(base),
  });
  assert.equal(fx.current(), 'ONE\ntwo\nTHREE');
});

test('post-write snapshots are cached for NORMAL files only', async () => {
  const normal = fixture();
  await normal.service.write('ses-a', { path: '/a.txt', content: 'x' });
  assert.equal(normal.reads.get('ses-a', 'w1', '/a.txt', normal.hashOf('x'))?.content, 'x');

  for (const level of ['SENSITIVE', 'SECRET']) {
    const guarded = fixture(level);
    await guarded.service.write('ses-a', { path: '/a.txt', content: 'x' });
    assert.equal(guarded.reads.get('ses-a', 'w1', '/a.txt', guarded.hashOf('x')), null, level);
  }
});
