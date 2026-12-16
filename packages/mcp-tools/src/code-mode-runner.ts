import { spawn } from 'node:child_process';
import { dirname, isAbsolute } from 'node:path';

export type CodeModeLaunch = {
  command: string;
  args?: readonly string[];
};
export type RunnerOptions = {
  launch: CodeModeLaunch;
  code: string;
  methods: readonly string[];
  call: (method: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;
  signal?: AbortSignal;
  deadlineMs?: number;
  maxCalls?: number;
  maxCodeBytes?: number;
  maxResultBytes?: number;
};

const MAX_FRAME = 64 * 1024;
const DEFAULT_BUDGET = 5_000;
const MAX_RPC_MS = 2_500;
const METHOD = /^[a-z][a-z0-9_]{0,63}$/;
const runError = (message: string) => new Error('Code Mode: ' + message);
const jsonObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

function requireKeys(value: Record<string, unknown>, keys: readonly string[]) {
  if (Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key))) {
    throw runError('Invalid runner message.');
  }
}

export async function runCodeMode(options: RunnerOptions): Promise<unknown> {
  const { launch, code, methods, call, signal } = options;
  const maxCode = Math.min(options.maxCodeBytes ?? 16 * 1024, 16 * 1024);
  const maxResult = Math.min(options.maxResultBytes ?? 8 * 1024, 8 * 1024);
  const maxCalls = Math.min(options.maxCalls ?? 8, 8);
  const deadline = Math.min(options.deadlineMs ?? DEFAULT_BUDGET, DEFAULT_BUDGET);
  if (signal?.aborted) throw runError('Cancelled.');
  if (!isAbsolute(launch.command)) throw runError('Sandbox unavailable.');
  if (!code.trim() || Buffer.byteLength(code) > maxCode) throw runError('Invalid code size.');
  if (
    methods.length === 0 ||
    methods.length > 32 ||
    new Set(methods).size !== methods.length ||
    methods.some((name) => !METHOD.test(name))
  ) {
    throw runError('Invalid capability list.');
  }
  const allowed = new Set(methods);
  return new Promise((resolve, reject) => {
    const child = spawn(launch.command, [...(launch.args ?? [])], {
      cwd: dirname(launch.command),
      env: {},
      shell: false,
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const rpc = new AbortController();
    const start = performance.now();
    let nextId = 1;
    let bytes = Buffer.alloc(0);
    let response: { value: unknown } | undefined;
    let busy = false;
    let failure: Error | undefined;
    let callTimer: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => stop(runError('Time limit exceeded.')), deadline);
    const cancel = () => stop(runError('Cancelled.'));

    function cleanup() {
      clearTimeout(timer);
      clearTimeout(callTimer);
      signal?.removeEventListener('abort', cancel);
      rpc.abort();
      child.stdin.destroy();
      child.stdout.destroy();
    }

    function stop(error: Error) {
      if (failure !== undefined) return;
      failure = error;
      cleanup();
      // Wait for 'close' to settle so the caller retains its concurrency slot
      // while the OS tears down the worker. The runner cannot launch descendants.
      child.kill('SIGKILL');
    }

    function send(value: unknown) {
      const frame = JSON.stringify(value);
      if (Buffer.byteLength(frame) > MAX_FRAME) throw runError('Capability reply too large.');
      child.stdin.write(frame + '\n');
    }

    async function invoke(id: number, method: string, args: Record<string, unknown>) {
      try {
        let value: unknown;
        let ok = true;
        try {
          value = await call(method, args, rpc.signal);
          if (value === undefined) ok = false;
        } catch {
          ok = false; // Never send internal exception strings or tool logs to the model.
        }
        if (failure !== undefined) return;
        clearTimeout(callTimer);
        busy = false;
        send(
          ok
            ? { v: 1, type: 'reply', id, ok, value }
            : { v: 1, type: 'reply', id, ok, error: 'Read unavailable.' },
        );
      } catch {
        stop(runError('Invalid capability reply.'));
      }
    }

    function onFrame(frame: Buffer) {
      if (busy || response) throw runError('Invalid runner sequence.');
      const msg: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(frame));
      if (!jsonObject(msg) || msg.v !== 1) throw runError('Invalid runner message.');
      if (msg.type === 'call') {
        requireKeys(msg, ['v', 'type', 'id', 'method', 'args']);
        if (
          msg.id !== nextId ||
          nextId > maxCalls ||
          typeof msg.method !== 'string' ||
          !allowed.has(msg.method) ||
          !jsonObject(msg.args)
        ) {
          throw runError('Capability call not allowed.');
        }
        busy = true;
        const remaining = deadline - (performance.now() - start);
        callTimer = setTimeout(
          () => stop(runError('Capability timed out.')),
          Math.min(remaining, MAX_RPC_MS),
        );
        void invoke(nextId++, msg.method, msg.args);
        return;
      }
      if (msg.type !== 'result' || typeof msg.ok !== 'boolean')
        throw runError('Invalid runner response.');
      if (!msg.ok) {
        requireKeys(msg, ['v', 'type', 'ok', 'error']);
        if (typeof msg.error !== 'string') throw runError('Invalid runner response.');
        throw runError('Program failed or exceeded its resource limits.');
      }
      requireKeys(msg, ['v', 'type', 'ok', 'value']);
      if (Buffer.byteLength(JSON.stringify(msg.value)) > maxResult)
        throw runError('Result too large.');
      response = { value: msg.value };
      child.stdin.end();
    }

    child.on('error', () => stop(runError('Sandbox unavailable.')));
    child.stdin.on('error', () => stop(runError('Sandbox connection closed.')));
    child.stdout.on('error', () => stop(runError('Sandbox connection closed.')));
    child.stdout.on('data', (chunk: Buffer) => {
      if (failure !== undefined) return;
      try {
        if (bytes.length + chunk.length > MAX_FRAME + 1) throw runError('Sandbox frame too large.');
        bytes = Buffer.concat([bytes, chunk]);
        let newline = bytes.indexOf(10);
        while (newline !== -1) {
          const frame = bytes.subarray(0, newline);
          bytes = bytes.subarray(newline + 1);
          onFrame(frame);
          newline = bytes.indexOf(10);
        }
      } catch (error) {
        stop(
          error instanceof Error && error.message.startsWith('Code Mode:')
            ? error
            : runError('Invalid sandbox output.'),
        );
      }
    });
    child.once('close', (status) => {
      cleanup();
      if (failure) reject(failure);
      else if (status !== 0 || bytes.length || !response)
        reject(runError('Sandbox exited without a valid result.'));
      else resolve(response.value);
    });
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) return cancel();
    try {
      send({ v: 1, type: 'run', code, methods });
    } catch {
      stop(runError('Invalid initial message.'));
    }
  });
}
