import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeSocket, paired } from './rpc-test-support';

const registered: Record<string, Array<(...args: any[]) => void>> = {};

function listener(name: string) {
  return {
    addListener(fn: (...args: any[]) => void) {
      registered[name] = [...(registered[name] ?? []), fn];
    },
    removeListener() {},
  };
}

beforeEach(() => {
  vi.resetModules();
  for (const key of Object.keys(registered)) delete registered[key];
  (globalThis as any).chrome = {
    runtime: {
      id: 'abcdefghijklmnopabcdefghijklmnop',
      onStartup: listener('startup'),
      onInstalled: listener('installed'),
      onMessage: listener('message'),
    },
    tabs: {
      onUpdated: listener('updated'),
      async query() {
        return [];
      },
    },
    // Unpaired, so the worker wires itself up but opens no socket.
    storage: { local: { get: async () => ({}), set: async () => undefined } },
  };
});

afterEach(() => {
  delete (globalThis as any).chrome;
  delete (globalThis as any).WebSocket;
  vi.unstubAllGlobals();
});

describe('service worker wiring', () => {
  it('connects a saved pairing as soon as the worker starts after reload', async () => {
    FakeSocket.last = null;
    (globalThis as any).chrome.storage.local.get = async () => paired;
    (globalThis as any).WebSocket = FakeSocket;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 426 })),
    );
    await import('./service-worker');
    await vi.waitFor(() => expect(FakeSocket.last).not.toBeNull());
  });

  it('re-establishes the socket on startup signal', async () => {
    const { startServiceWorker } = await import('./service-worker');
    // Importing the module already starts one worker, as it does in Chrome.
    // Reset the registry so the assertions describe the instance held here.
    for (const key of Object.keys(registered)) delete registered[key];
    const rpc = startServiceWorker();
    const connect = vi.spyOn(rpc, 'connect').mockResolvedValue(undefined);

    expect(registered['startup'], 'startup has no listener').toHaveLength(1);
    registered['startup']![0]!();
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it('reconnects when the options page reports a successful pairing or popup sends connect', async () => {
    const { startServiceWorker } = await import('./service-worker');
    // Importing the module already starts one worker, as it does in Chrome.
    // Reset the registry so the assertions describe the instance held here.
    for (const key of Object.keys(registered)) delete registered[key];
    const rpc = startServiceWorker();
    const connect = vi.spyOn(rpc, 'connect').mockResolvedValue(undefined);
    registered.message![0]!({ type: 'aevra:paired' });
    expect(connect).toHaveBeenCalledTimes(1);
    registered.message![0]!({ type: 'aevra:connect' });
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it('disconnects when aevra:disconnect message arrives', async () => {
    const { startServiceWorker } = await import('./service-worker');
    for (const key of Object.keys(registered)) delete registered[key];
    const rpc = startServiceWorker();
    const disconnect = vi.spyOn(rpc, 'disconnect').mockImplementation(() => {});
    registered.message![0]!({ type: 'aevra:disconnect' });
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('responds to aevra:getStatus with connection state', async () => {
    const { startServiceWorker } = await import('./service-worker');
    for (const key of Object.keys(registered)) delete registered[key];
    const rpc = startServiceWorker();
    vi.spyOn(rpc, 'isConnected').mockReturnValue(true);
    let reply: any;
    registered.message![0]!({ type: 'aevra:getStatus' }, {}, (response: any) => {
      reply = response;
    });
    expect(reply).toEqual(
      expect.objectContaining({ connected: true, state: 'unpaired', lastErrorCode: null }),
    );
  });

  it('attempts to connect when aevra:getStatus arrives and disconnected', async () => {
    const { startServiceWorker } = await import('./service-worker');
    for (const key of Object.keys(registered)) delete registered[key];
    const rpc = startServiceWorker();
    vi.spyOn(rpc, 'isConnected').mockReturnValue(false);
    const connect = vi.spyOn(rpc, 'connect').mockResolvedValue(undefined);
    let reply: any;
    registered.message![0]!({ type: 'aevra:getStatus' }, {}, (response: any) => {
      reply = response;
    });
    expect(connect).toHaveBeenCalledTimes(1);
    expect(reply).toEqual(
      expect.objectContaining({ connected: false, state: 'unpaired', lastErrorCode: null }),
    );
  });

  it('records forwarded console text without reconnecting', async () => {
    const { startServiceWorker } = await import('./service-worker');
    const { createChromeBridge } = await import('./bridge');
    const rpc = startServiceWorker();
    const connect = vi.spyOn(rpc, 'connect').mockResolvedValue(undefined);

    (globalThis as any).chrome.scripting = {
      executeScript: async () => [{ documentId: 'fixture-document' }],
    };
    registered.message![0]!(
      { type: 'aevra:console', text: 'page said something' },
      { tab: { id: 1 }, frameId: 0, documentId: 'fixture-document' },
    );
    registered.message![0]!({ type: 'aevra:console', text: 'untrusted source' }, {});
    registered.message![0]!(
      { type: 'aevra:console', text: 'subframe source' },
      { tab: { id: 1 }, frameId: 2, documentId: 'fixture-document' },
    );
    expect(connect).not.toHaveBeenCalled();
    const entries = await createChromeBridge().logs('console', 10, '1');
    expect(entries).toHaveLength(1);
    expect(entries.at(-1)!.text).toBe('page said something');
  });

  it('falls back cleanly when Firefox omits documentId in console sender and executeScript', async () => {
    const { startServiceWorker } = await import('./service-worker');
    const { createChromeBridge } = await import('./bridge');
    startServiceWorker();
    (globalThis as any).chrome.scripting = {
      executeScript: async () => [{ result: 'https://one.test' }],
    };
    registered.message![0]!(
      { type: 'aevra:console', text: 'firefox log', level: 'warn' },
      { tab: { id: 1 }, frameId: 0, url: 'https://one.test/page' },
    );
    const entries = await createChromeBridge().logs('console', 10, '1');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: 'console', level: 'warn', text: 'firefox log' });
  });

  it('Firefox without documentId never returns logs of an earlier page in the tab', async () => {
    const { startServiceWorker } = await import('./service-worker');
    const { createChromeBridge } = await import('./bridge');
    startServiceWorker();
    let origin: string | undefined = 'https://one.test';
    (globalThis as any).chrome.scripting = { executeScript: async () => [{ result: origin }] };
    const send = (text: string, url?: string) =>
      registered.message![0]!(
        { type: 'aevra:console', text },
        { tab: { id: 1 }, frameId: 0, ...(url ? { url } : {}) },
      );
    send('from one', 'https://one.test/a');
    send('unknown page');

    // The tab moved to another host and the old page's logs were never cleared.
    origin = 'https://two.test';
    expect(await createChromeBridge().logs('console', 10, '1')).toEqual([]);
    send('from two', 'https://two.test/b');
    expect((await createChromeBridge().logs('console', 10, '1')).map((e) => e.text)).toEqual([
      'from two',
    ]);

    // A page that reports no origin fails closed.
    origin = undefined;
    expect(await createChromeBridge().logs('console', 10, '1')).toEqual([]);
  });

  it('Firefox without documentId never shares logs between opaque-origin pages', async () => {
    const { startServiceWorker } = await import('./service-worker');
    const { createChromeBridge } = await import('./bridge');
    startServiceWorker();
    // file:, about:blank and data: pages all report the opaque origin "null".
    (globalThis as any).chrome.scripting = { executeScript: async () => [{ result: 'null' }] };
    const send = (text: string, url: string) =>
      registered.message![0]!({ type: 'aevra:console', text }, { tab: { id: 1 }, frameId: 0, url });
    send('from a local file', 'file:///C:/private/notes.html');
    send('from blank', 'about:blank');
    expect(await createChromeBridge().logs('console', 10, '1')).toEqual([]);
  });

  it('clears a tab console buffer when its top-level document navigates', async () => {
    const { startServiceWorker } = await import('./service-worker');
    const { createChromeBridge } = await import('./bridge');
    startServiceWorker();
    (globalThis as any).chrome.scripting = {
      executeScript: async () => [{ documentId: 'doc-1', result: 'https://one.test' }],
    };
    const send = (tab: number, text: string) =>
      registered.message![0]!(
        { type: 'aevra:console', text },
        { tab: { id: tab }, frameId: 0, documentId: 'doc-1', url: 'https://one.test/' },
      );
    send(1, 'tab one');
    send(2, 'tab two');
    registered.updated![0]!(1, { status: 'complete' }, {});
    expect(await createChromeBridge().logs('console', 10, '1')).toHaveLength(1);
    registered.updated![0]!(1, { status: 'loading' }, {});
    expect(await createChromeBridge().logs('console', 10, '1')).toEqual([]);
    expect(await createChromeBridge().logs('console', 10, '2')).toHaveLength(1);
    send(1, 'after');
    registered.updated![0]!(1, { url: 'https://two.test/' }, {});
    expect(await createChromeBridge().logs('console', 10, '1')).toEqual([]);
  });

  it('ignores an unrecognised runtime message', async () => {
    const { startServiceWorker } = await import('./service-worker');
    // Importing the module already starts one worker, as it does in Chrome.
    // Reset the registry so the assertions describe the instance held here.
    for (const key of Object.keys(registered)) delete registered[key];
    const rpc = startServiceWorker();
    const connect = vi.spyOn(rpc, 'connect').mockResolvedValue(undefined);
    registered.message![0]!({ type: 'something-else' });
    registered.message![0]!(undefined);
    expect(connect).not.toHaveBeenCalled();
  });

  it('resets circuit breaker and connects with force when visiting Aevra Web UI', async () => {
    const { startServiceWorker } = await import('./service-worker');
    for (const key of Object.keys(registered)) delete registered[key];
    const rpc = startServiceWorker();
    const connect = vi.spyOn(rpc, 'connect').mockResolvedValue(undefined);

    (globalThis as any).chrome.storage.local.get = async () => paired;
    registered.updated![0]!(1, { url: 'https://127.0.0.1:47831/#dashboard' }, {});
    await vi.waitFor(() => expect(connect).toHaveBeenCalledWith(true));
    expect(connect).toHaveBeenCalledWith(true);

    registered.updated![0]!(2, { url: 'https://google.com' }, {});
    // Non-Aevra pages should NOT trigger connection attempts
    expect(connect).toHaveBeenCalledTimes(1);
  });
});
