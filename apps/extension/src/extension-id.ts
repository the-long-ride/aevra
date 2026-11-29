/**
 * The id this extension presents at pairing, which must equal the id its
 * WebSocket `Origin` names. Chromium puts `runtime.id` in the origin. Firefox
 * puts the per-install internal UUID in a `moz-extension://` origin while
 * `runtime.id` is the manifest's gecko id, so read the UUID from the
 * extension's own URL there.
 */
export function pairingExtensionId(): string {
  const runtime = chrome.runtime;
  try {
    const url = new URL(runtime?.getURL?.('') ?? '');
    if (url.protocol === 'moz-extension:' && url.hostname) return url.hostname;
  } catch {
    // No usable extension URL: fall back to the runtime id.
  }
  return runtime?.id ?? '';
}
