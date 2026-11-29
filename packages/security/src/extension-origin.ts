const CHROME_ID = '[a-p]{32}';
const FIREFOX_ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

const EXTENSION_ORIGIN = new RegExp(
  `^(?:chrome-extension://(${CHROME_ID})|moz-extension://(${FIREFOX_ID}))$`,
);
const EXTENSION_ID = new RegExp(`^(?:${CHROME_ID}|${FIREFOX_ID})$`);

/**
 * The extension id a WebSocket `Origin` header names, or null.
 *
 * Chromium sends `chrome-extension://<32 letters a-p>`. Firefox sends
 * `moz-extension://<lowercase UUID>`, the per-install internal id rather than
 * the manifest's gecko id. Nothing may follow the id and no other scheme
 * matches, so a pairing stays bound to exactly the id its origin names.
 */
export function extensionIdFromOrigin(origin: string): string | null {
  const match = EXTENSION_ORIGIN.exec(origin);
  return match?.[1] ?? match?.[2] ?? null;
}

/** True for an id `extensionIdFromOrigin` can return: Chromium or Firefox form. */
export function isExtensionId(value: unknown): value is string {
  return typeof value === 'string' && EXTENSION_ID.test(value);
}
