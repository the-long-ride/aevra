import { AevraToolError } from './errors.js';
import type { SettingsReader } from './service-types.js';
import { isGroupEnabled, toolGroupOf, type ConnectorProfile } from './tool-groups.js';

export const TOOL_SWITCH_SETTING = 'tools.disabled';

export type ToolAvailabilityStatus =
  'allowed' | 'connector-disabled' | 'group-disabled' | 'global-disabled';

/** Core tools (status, workspace, approvals, operations) can never be switched off. */
export function isToolLocked(name: string): boolean {
  return toolGroupOf(name) === 'core';
}

/** Stored names, locked ones filtered out; tolerates any malformed stored value. */
export function disabledToolNames(settings?: Pick<SettingsReader, 'get'>): ReadonlySet<string> {
  const stored = settings?.get<unknown>(TOOL_SWITCH_SETTING, { names: [] });
  const names =
    stored && typeof stored === 'object' && Array.isArray((stored as { names?: unknown }).names)
      ? ((stored as { names: unknown[] }).names as unknown[])
      : [];
  return new Set(
    names.filter((name): name is string => typeof name === 'string' && !isToolLocked(name)),
  );
}

/**
 * Precedence:
 * 1. Core tools are always allowed.
 * 2. Connector `disabledTools` turns the tool off for this connector.
 * 3. Connector `enabledTools` turns the tool on for this connector (wins over global Settings > Tools and `toolGroups`).
 * 4. Connector `toolGroups` disables groups not listed.
 * 5. Global `Settings > Tools` (`globalDisabled`) disables tools not overridden above.
 */
export function resolveToolAvailability(
  name: string,
  globalDisabled: ReadonlySet<string>,
  profile?: ConnectorProfile,
): ToolAvailabilityStatus {
  if (isToolLocked(name)) return 'allowed';
  if (profile?.disabledTools?.includes(name)) return 'connector-disabled';
  if (profile?.enabledTools?.includes(name)) return 'allowed';
  if (!isGroupEnabled(toolGroupOf(name), profile?.toolGroups)) return 'group-disabled';
  if (globalDisabled.has(name)) return 'global-disabled';
  return 'allowed';
}

export function assertToolAvailable(
  name: string,
  globalDisabled: ReadonlySet<string>,
  profile?: ConnectorProfile,
): void {
  const status = resolveToolAvailability(name, globalDisabled, profile);
  if (status === 'allowed') return;
  if (status === 'group-disabled') {
    throw new AevraToolError(
      'TOOL_GROUP_DISABLED',
      `Tool ${name} is in the "${toolGroupOf(name)}" group, which is disabled for this connector. Enable it under Connections > Tool surface.`,
    );
  }
  if (status === 'connector-disabled') {
    throw new AevraToolError('TOOL_DISABLED', `Tool ${name} is turned off for this connector.`);
  }
  throw new AevraToolError('TOOL_DISABLED', `Tool ${name} is turned off in Settings > Tools.`);
}

export function filterAvailableTools<T extends { name: string }>(
  tools: readonly T[],
  globalDisabled: ReadonlySet<string>,
  profile?: ConnectorProfile,
): T[] {
  return tools.filter(
    (tool) => resolveToolAvailability(tool.name, globalDisabled, profile) === 'allowed',
  );
}

/** Reads the live set from a service that exposes it; absent means nothing is disabled. */
export function serviceDisabledTools(service: unknown): ReadonlySet<string> {
  const read = (service as { disabledToolNames?: () => ReadonlySet<string> } | null)
    ?.disabledToolNames;
  return typeof read === 'function' ? read.call(service) : new Set();
}
