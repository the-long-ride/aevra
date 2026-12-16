import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runCodeMode } from '../src/code-mode-runner.js';

const statement = 'return 1;';
const node = (script: string) => ({
  command: process.execPath,
  args: ['--input-type=module', '-e', script],
});
const peer = (script: string) => `
const rl = (await import('node:readline')).createInterface({ input: process.stdin });
const exchange = rl[Symbol.asyncIterator]();
const recv = async () => JSON.parse((await exchange.next()).value);
const send = (x) => process.stdout.write(JSON.stringify({ v: 1, ...x }) + '\\n');
const initial = await recv();
${script}
process.exit(0);`;

test('runner broker accepts sequential declared calls and returns only the result', async () => {
  const observed: string[] = [];
  const result = await runCodeMode({
    launch: node(
      peer(`
      send({ type: 'call', id: 1, method: 'status', args: {} });
      const a = await recv();
      if (a.value.ready) {
        send({ type: 'call', id: 2, method: 'count', args: {} });
        const b = await recv();
        send({ type: 'result', ok: true, value: b.value.count });
      }
    `),
    ),
    code: statement,
    methods: ['status', 'count'],
    async call(method) {
      observed.push(method);
      return method === 'status' ? { ready: true, text: 'not in final output' } : { count: 2 };
    },
  });
  assert.deepEqual(observed, ['status', 'count']);
  assert.equal(result, 2);
});

test('runner broker refuses undeclared methods and malformed output', async () => {
  for (const script of [
    `send({ type: 'call', id: 1, method: 'command', args: {} });`,
    `send({ type: 'call', id: 2, method: 'status', args: {} });`,
    `send({ type: 'result', ok: true, value: 'too long'.repeat(100) });`,
  ]) {
    await assert.rejects(
      runCodeMode({
        launch: node(peer(script)),
        code: statement,
        methods: ['status'],
        maxResultBytes: 64,
        async call() {
          assert.fail('No broker call should be allowed');
        },
      }),
      /Code Mode/,
    );
  }
});

test('disconnect cancels a blocked broker and reaps the worker', async () => {
  const request = new AbortController();
  let cancelled = false;
  await assert.rejects(
    runCodeMode({
      launch: node(
        peer(`
      send({ type: 'call', id: 1, method: 'status', args: {} });
      await recv();
    `),
      ),
      code: statement,
      methods: ['status'],
      signal: request.signal,
      async call(_method, _args, signal) {
        return new Promise((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              cancelled = true;
              resolve({ ok: true });
            },
            { once: true },
          );
          setImmediate(() => request.abort());
        });
      },
    }),
    /Code Mode/,
  );
  assert.equal(cancelled, true);
});

test('hard deadline rejects a worker that never sends a frame', async () => {
  await assert.rejects(
    runCodeMode({
      launch: node('setTimeout(() => {}, 10_000);'),
      code: statement,
      methods: ['status'],
      deadlineMs: 250,
      async call() {
        assert.fail('Runner sends no frames');
      },
    }),
    /Time limit exceeded/,
  );
});
