import type { BrowserLogEntry } from '../../../packages/protocol/src/browser.js';
const MAX_LOGS = 500;
const consoleLogs: Array<{
  tabId: number;
  documentId: string;
  origin?: string | undefined;
  entry: BrowserLogEntry;
}> = [];

/**
 * A usable page origin, or undefined. Opaque origins (`file:`, `about:blank`,
 * `data:`, sandboxed pages) all serialize as "null", so they can never tell one
 * page from another and are treated as missing.
 */
export function distinctOrigin(origin: unknown): string | undefined {
  return typeof origin === 'string' && origin && origin !== 'null' ? origin : undefined;
}

/** Origin of a sender's page URL, or undefined when it is missing, opaque or not a URL. */
export function senderOrigin(sender?: { url?: string; tab?: { url?: string } }) {
  for (const raw of [sender?.url, sender?.tab?.url]) {
    if (!raw) continue;
    try {
      const origin = distinctOrigin(new URL(raw).origin);
      if (origin) return origin;
    } catch {
      // try the next candidate
    }
  }
  return undefined;
}

export function recordConsoleLog(
  text: string,
  level = 'log',
  source?: { tabId: number; documentId: string; origin?: string | undefined },
): void {
  if (!source?.documentId || !Number.isInteger(source.tabId)) return;
  consoleLogs.push({
    ...source,
    entry: { at: new Date().toISOString(), kind: 'console', level, text },
  });
  if (consoleLogs.length > MAX_LOGS) consoleLogs.splice(0, consoleLogs.length - MAX_LOGS);
}

/** Drops a tab's buffered logs when its top-level document navigates away. */
export function clearConsoleLogs(tabId?: number): void {
  if (tabId === undefined) consoleLogs.length = 0;
  else
    for (let index = consoleLogs.length - 1; index >= 0; index--)
      if (consoleLogs[index]!.tabId === tabId) consoleLogs.splice(index, 1);
}

export async function readConsoleLogs(id: number, limit: number): Promise<BrowserLogEntry[]> {
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId: id, frameIds: [0] },
    world: 'ISOLATED',
    func: () => location.origin,
  });
  if (!frame) return [];
  // Chrome identifies the current document exactly. Firefox may omit documentId, so
  // the tab-wide fallback must also match the page origin: a late message from a
  // previous page of this tab (navigation clears the buffer, but is asynchronous)
  // can then never be read back under another host's grant. A missing or opaque
  // ("null") origin fails closed.
  const docId = frame.documentId ?? `tab-${id}`;
  const currentOrigin = frame.documentId === undefined ? distinctOrigin(frame.result) : undefined;
  return consoleLogs
    .filter(
      (row) =>
        row.tabId === id &&
        row.documentId === docId &&
        (frame.documentId !== undefined ||
          (currentOrigin !== undefined && row.origin === currentOrigin)),
    )
    .slice(-Math.max(1, limit))
    .map((row) => ({ ...row.entry }));
}
