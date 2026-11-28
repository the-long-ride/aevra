import { compareOrdinal } from '../../../../packages/mcp-tools/src/canonical-json.js';
import {
  RESULT_FORMATS,
  TOOL_GROUPS,
  type ConnectorProfile,
  type ResultFormat,
  type ToolGroup,
} from '../../../../packages/mcp-tools/src/tool-groups.js';
import { isToolLocked } from '../../../../packages/mcp-tools/src/tool-switches.js';

const SETTINGS_KEY = 'mcp.connectorProfiles';
const MAX_ACTOR_LENGTH = 200;
const MAX_TOOL_NAME_LENGTH = 200;
const TOOL_NAME_PATTERN = /^[A-Za-z0-9_.:-]+$/;
const ALLOWED_FIELDS = new Set(['toolGroups', 'resultFormat', 'enabledTools', 'disabledTools']);

/** The slice of SettingsRepository this store needs. */
export interface ProfileSettings {
  get<T>(key: string, fallback: T): T;
  set(key: string, value: unknown): void;
}

function invalid(message: string): Error {
  return Object.assign(new Error(message), { status: 400, code: 'INVALID_CONNECTOR_PROFILE' });
}

function parseToolList(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw invalid(`${field} must be a list.`);
  const out = new Set<string>();
  for (const item of value) {
    if (
      typeof item !== 'string' ||
      item.length === 0 ||
      item.length > MAX_TOOL_NAME_LENGTH ||
      !TOOL_NAME_PATTERN.test(item)
    ) {
      throw invalid(`${field} must contain valid tool names.`);
    }
    out.add(item);
  }
  return [...out].sort(compareOrdinal);
}

/** Validates and normalises: defaults are omitted so an unrestricted connector stores nothing. */
export function parseConnectorProfile(input: unknown): ConnectorProfile {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw invalid('Connector profile must be an object.');
  }
  const source = input as Record<string, unknown>;
  for (const key of Object.keys(source)) {
    if (!ALLOWED_FIELDS.has(key)) {
      throw invalid(`Unknown profile field: ${key}.`);
    }
  }
  const profile: ConnectorProfile = {};
  if (source.toolGroups !== undefined) {
    if (!Array.isArray(source.toolGroups)) throw invalid('toolGroups must be a list.');
    for (const group of source.toolGroups) {
      if (!(TOOL_GROUPS as readonly unknown[]).includes(group)) {
        throw invalid(`Unknown tool group: ${String(group)}.`);
      }
    }
    const chosen = new Set(source.toolGroups as ToolGroup[]);
    const ordered = TOOL_GROUPS.filter((group) => chosen.has(group));
    if (ordered.length !== TOOL_GROUPS.length) profile.toolGroups = ordered;
  }
  if (source.resultFormat !== undefined) {
    if (!(RESULT_FORMATS as readonly unknown[]).includes(source.resultFormat)) {
      throw invalid('resultFormat must be both, text or structured.');
    }
    if (source.resultFormat !== 'both') profile.resultFormat = source.resultFormat as ResultFormat;
  }
  const rawEnabled =
    source.enabledTools !== undefined ? parseToolList(source.enabledTools, 'enabledTools') : [];
  const disabledTools =
    source.disabledTools !== undefined ? parseToolList(source.disabledTools, 'disabledTools') : [];
  const locked = disabledTools.filter((name) => isToolLocked(name));
  if (locked.length) {
    throw invalid(`Core tools cannot be disabled: ${locked.join(', ')}.`);
  }
  const enabledTools = rawEnabled.filter((name) => !isToolLocked(name));
  const disabledSet = new Set(disabledTools);
  const overlap = enabledTools.filter((name) => disabledSet.has(name));
  if (overlap.length) {
    throw invalid(`Tool cannot be both enabled and disabled: ${overlap.join(', ')}.`);
  }
  if (enabledTools.length) profile.enabledTools = enabledTools;
  if (disabledTools.length) profile.disabledTools = disabledTools;
  return profile;
}

/** The actor key rules shared by every per-connector store. */
export function isValidConnectorActor(actor: unknown): actor is string {
  return (
    typeof actor === 'string' &&
    actor.length > 0 &&
    actor.length <= MAX_ACTOR_LENGTH &&
    actor !== '__proto__' &&
    !/[\u0000-\u001f]/.test(actor)
  );
}

function checkActor(actor: unknown): string {
  if (!isValidConnectorActor(actor)) throw invalid('Invalid connector actor.');
  return actor;
}

/** Per-connector tool surface, kept in one settings key and cached after the first read. */
export class ConnectorProfileStore {
  private cache: Map<string, ConnectorProfile> | undefined;

  constructor(private readonly settings: ProfileSettings) {}

  all(): Map<string, ConnectorProfile> {
    return (this.cache ??= this.load());
  }

  get(actor: string): ConnectorProfile | undefined {
    return this.all().get(actor);
  }

  set(actor: string, input: unknown): ConnectorProfile {
    const key = checkActor(actor);
    const profile = parseConnectorProfile(input);
    const next = new Map(this.all());
    if (Object.keys(profile).length) next.set(key, profile);
    else next.delete(key);
    this.settings.set(SETTINGS_KEY, Object.fromEntries(next));
    this.cache = next;
    return profile;
  }

  private load(): Map<string, ConnectorProfile> {
    const map = new Map<string, ConnectorProfile>();
    try {
      const stored = this.settings.get<unknown>(SETTINGS_KEY, {});
      if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return map;
      for (const [actor, value] of Object.entries(stored)) {
        try {
          const profile = parseConnectorProfile(value);
          if (Object.keys(profile).length) map.set(actor, profile);
        } catch {
          // Ignore one bad entry; keep the rest.
        }
      }
    } catch {
      // Corrupt settings read as no profiles; the next save rewrites the key.
    }
    return map;
  }
}
