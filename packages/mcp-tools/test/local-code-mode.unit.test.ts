import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { bundledCodeModeRunner, createCodeModeLocator } from '../src/code-mode-package.js';
import { runCodeMode } from '../src/code-mode-runner.js';
import { createLocalCodeMode } from '../src/local-code-mode.js';
import type { SecuritySession } from '../../../apps/core/src/sessions/session-types.js';

const session: SecuritySession = {
  id: 'example',
  subject: 'subject',
  actor: 'actor',
  createdAt: '',
  lastActivityAt: '',
};
const preview = {
  workspaceCount: 1,
  selection: 'single' as const,
  fileReadGrantCount: 1,
  revision: 'original',
};
const sources = { get: () => session, previewWorkspaceAccess: () => preview };
const settings = {
  get: <T>(key: string, fallback: T) =>
    key === 'execution.settings' ? ({ codeModeEnabled: true } as T) : fallback,
};

test('the switch alone cannot expose discovery or execution without a valid packaged sandbox', async () => {
  const service = createLocalCodeMode(sources, settings, () => undefined);
  assert.equal(service.enabled(), false);
  assert.deepEqual(service.tools(), []);
  assert.throws(() => service.search(session.id, {}), /not installed/);
  await assert.rejects(service.call(session.id, { code: 'return 1;' }), /not installed/);
});

test('broker refuses invalid capabilities and discards result when session policy changes mid-run', async () => {
  let revision = 'original';
  const service = createLocalCodeMode(
    { get: () => session, previewWorkspaceAccess: () => ({ ...preview, revision }) },
    settings,
    () => ({ command: process.execPath }),
    async ({ call, methods }) => {
      const signal = new AbortController().signal;
      assert.deepEqual(methods, ['aevra_status', 'workspace_lease_summary']);
      await assert.rejects(call('command_run', {}, signal), /unavailable/);
      await assert.rejects(call('aevra_status', { sessionId: 'other' }, signal), /unavailable/);
      assert.deepEqual(await call('aevra_status', {}, signal), { ready: true, workspaceCount: 1 });
      revision = 'replaced-same-count';
      return 1;
    },
  );
  assert.deepEqual(service.tools({ disabledTools: ['code_mode'] }), []);
  assert.throws(
    () => service.search(session.id, {}, { disabledTools: ['code_mode_search'] }),
    /off/,
  );
  assert.equal(
    service.search(session.id, { query: 'readiness' }).capabilities[0]?.name,
    'aevra_status',
  );
  await assert.rejects(service.call(session.id, { code: 'return 1;' }), /access changed/);
});

test('package locator rejects a missing, corrupt, or wrong-protocol runner', () => {
  const root = mkdtempSync(join(tmpdir(), 'aevra-code-mode-package-'));
  try {
    const lookup = createCodeModeLocator(pathToFileURL(root + sep));
    assert.equal(lookup(), undefined);
    const target = join(root, process.platform + '-' + process.arch);
    mkdirSync(target);
    const binary = join(
      target,
      process.platform === 'win32' ? 'aevra-code-mode.exe' : 'aevra-code-mode',
    );
    const manifest = join(target, 'manifest.json');
    const fixture = Buffer.from('fixture, never executed');
    writeFileSync(binary, fixture, { mode: 0o755 });
    assert.equal(lookup(), undefined);
    writeFileSync(manifest, JSON.stringify({ protocol: 1, sha256: '0'.repeat(64) }));
    assert.equal(lookup(), undefined);
    const sha256 = createHash('sha256').update(fixture).digest('hex');
    writeFileSync(manifest, JSON.stringify({ protocol: 2, sha256 }));
    assert.equal(lookup(), undefined);
    writeFileSync(manifest, JSON.stringify({ protocol: 1, sha256 }));
    assert.deepEqual(lookup(), { command: binary });
    writeFileSync(binary, 'modified after an accepted lookup');
    assert.equal(lookup(), undefined);
    const replacementDigest = createHash('sha256').update(readFileSync(binary)).digest('hex');
    writeFileSync(manifest, JSON.stringify({ protocol: 1, sha256: replacementDigest }));
    assert.equal(lookup(), undefined);
    assert.deepEqual(createCodeModeLocator(pathToFileURL(root + sep))(), { command: binary });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const sandbox = bundledCodeModeRunner();
if (process.env.AEVRA_REQUIRE_CODE_MODE_TESTS === '1')
  assert.ok(sandbox, 'Expected a verified packaged Code Mode runtime');
test(
  'real packaged runner executes dependent reads and returns only transformed JSON',
  { skip: !sandbox },
  async () => {
    for (const matches of [true, false]) {
      const calls: string[] = [];
      const value = await runCodeMode({
        launch: sandbox!,
        methods: ['look', 'lookup'],
        code: `const first = await tools.look({});
      if (!first.text.includes('next')) return [];
      const second = await tools.lookup({ key: first.key });
      return second.items.filter(x => x.startsWith('Q')).map(x => x.length);`,
        async call(name, args) {
          calls.push(name);
          if (name === 'look')
            return { text: matches ? 'private next data' : 'private skip data', key: 'lift' };
          assert.deepEqual(args, { key: 'lift' });
          return { items: ['Quarter', 'skip', 'Q'] };
        },
      });
      assert.deepEqual(value, matches ? [7, 1] : []);
      assert.deepEqual(calls, matches ? ['look', 'lookup'] : ['look']);
      assert.ok(!JSON.stringify(value).includes('private'));
    }
  },
);

test(
  'real packaged sandbox exposes no ambient capabilities, and fails on a nonterminating program',
  { skip: !sandbox },
  async () => {
    const options = {
      launch: sandbox!,
      methods: ['look'],
      async call() {
        assert.fail('No capability should be used');
      },
    };
    const globals = await runCodeMode({
      ...options,
      code: 'return [typeof process, typeof require, typeof fetch, typeof WebSocket, typeof console, typeof __code_mode_rpc__];',
    });
    assert.deepEqual(globals, Array(6).fill('undefined'));
    await assert.rejects(runCodeMode({ ...options, code: 'while (true) {}' }), /Code Mode/);
    await assert.rejects(
      runCodeMode({ ...options, code: 'return new Array(65536).fill(1);' }),
      /Code Mode/,
    );
  },
);
