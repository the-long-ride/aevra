import type { SessionManager } from '../../../apps/core/src/sessions/session-manager.js';
import type { WorkspaceAccessPreview } from '../../../apps/core/src/sessions/workspace-access-preview.js';
import type { SettingsReader } from './service-types.js';
import type { ConnectorProfile } from './tool-groups.js';
import { AevraToolError } from './errors.js';
import { disabledToolNames, resolveToolAvailability } from './tool-switches.js';

const countSchema = { type: 'integer', minimum: 0 };
const selectionSchema = { enum: ['none', 'single', 'multiple'] };
const statusFields = { ready: { const: true }, workspaceCount: countSchema };
const leaseFields = {
  workspaceCount: countSchema,
  selection: selectionSchema,
  fileReadGrantCount: countSchema,
  fileReadToolVisible: { type: 'boolean' },
};

function summarySchema(properties: Record<string, unknown>) {
  return {
    type: 'object',
    required: Object.keys(properties),
    additionalProperties: false,
    properties,
  };
}

const values = [
  { type: 'boolean' },
  countSchema,
  selectionSchema,
  summarySchema(statusFields),
  summarySchema(leaseFields),
];

export const LOCAL_CODE_MODE_TOOL = {
  name: 'code_mode',
  description:
    'Run a restricted local preflight. Assign const s = await tools.aevra_status({}); or const w = await tools.workspace_lease_summary({}); (one per line, up to four), then return s;, return w.selection;, or return [s, w];. Workspace lease summary also includes workspaceCount, fileReadGrantCount (baseline leases), and fileReadToolVisible (connector policy). Only the current session is visible.',
  inputSchema: {
    type: 'object',
    required: ['code'],
    properties: { code: { type: 'string', maxLength: 1024 } },
    additionalProperties: false,
  },
  outputSchema: summarySchema({
    result: {
      anyOf: [...values, { type: 'array', minItems: 2, maxItems: 4, items: { anyOf: values } }],
    },
  }),
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
};

const MAX_BYTES = 1024;
const MAX_CALLS = 4;
const CALL =
  /^const[ \t]+([a-zA-Z][a-zA-Z0-9_]{0,31})[ \t]*=[ \t]*await[ \t]+tools\.(aevra_status|workspace_lease_summary)\([ \t]*\{[ \t]*\}[ \t]*\);$/;
const RETURN = /^return[ \t]+(.+);$/;
const MEMBER =
  /^([a-zA-Z][a-zA-Z0-9_]{0,31})(?:\.(ready|workspaceCount|selection|fileReadGrantCount|fileReadToolVisible))?$/;

type Status = { ready: true; workspaceCount: number };
type LeaseSummary = WorkspaceAccessPreview & { fileReadToolVisible: boolean };
type Method = 'aevra_status' | 'workspace_lease_summary';
type Value = Status | LeaseSummary | boolean | number | WorkspaceAccessPreview['selection'];

function invalid(message: string): never {
  throw new AevraToolError('INVALID_REQUEST', 'Code Mode: ' + message);
}

/** Parse the entire program first; never compile or execute submitted JavaScript. */
export async function runLocalCodeMode(
  args: unknown,
  readWorkspaceAccess: () => LeaseSummary,
): Promise<{ result: Value | Value[] }> {
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('expected a code string.');
  const record = args as Record<string, unknown>;
  const code = record.code;
  if (
    Object.keys(record).length !== 1 ||
    !Object.hasOwn(record, 'code') ||
    typeof code !== 'string'
  ) {
    invalid('expected only the code field.');
  }
  if (code.length > MAX_BYTES || Buffer.byteLength(code, 'utf8') > MAX_BYTES) {
    invalid('code exceeds the 1024-byte limit.');
  }
  const lines = code
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2 || lines.length > MAX_CALLS + 1) {
    invalid('expected one to four preflight calls and a return statement.');
  }
  const assignments = new Map<string, Method>();
  const resultLine = lines.pop()!;
  for (const line of lines) {
    const [, name, method] = CALL.exec(line) ?? [];
    if (!name || assignments.has(name))
      invalid('only unique assignments to fixed preflight calls are permitted.');
    assignments.set(name, method as Method);
  }
  const raw = RETURN.exec(resultLine)?.[1];
  if (!raw) invalid('return a declared result, its field, or an array of two to four such values.');
  const list = raw.startsWith('[') && raw.endsWith(']');
  const expressions = list
    ? raw
        .slice(1, -1)
        .split(',')
        .map((x) => x.trim())
    : [raw];
  if (list && (expressions.length < 2 || expressions.length > MAX_CALLS)) {
    invalid('return an array of two to four values.');
  }
  const references = expressions.map((expression) => {
    const [, name, field] = MEMBER.exec(expression) ?? [];
    const method = name ? assignments.get(name) : undefined;
    if (
      !method ||
      (field && !Object.hasOwn(method === 'aevra_status' ? statusFields : leaseFields, field))
    ) {
      invalid('only declared preflight results and their listed fields can be returned.');
    }
    return { method, field };
  });

  // Both permitted reads share one current snapshot, and cannot accept a target.
  const lease = readWorkspaceAccess();
  const status: Status = { ready: true, workspaceCount: lease.workspaceCount };
  const result = references.map(({ method, field }) => {
    const value = method === 'aevra_status' ? status : lease;
    return field ? (value as Record<string, Value>)[field]! : value;
  });
  return { result: list ? result : result[0]! };
}

export function createLocalCodeMode(
  sessions: Pick<SessionManager, 'get' | 'previewWorkspaceAccess'>,
  settings?: SettingsReader,
) {
  const enabled = () =>
    settings?.get<{ codeModeEnabled?: unknown }>('execution.settings', {})?.codeModeEnabled ===
    true;
  return {
    enabled,
    async call(sessionId: string, args: unknown, profile?: ConnectorProfile) {
      if (!enabled() || profile?.disabledTools?.includes(LOCAL_CODE_MODE_TOOL.name)) {
        throw new AevraToolError('TOOL_DISABLED', 'Local Code Mode is off for this connection.');
      }
      if (!sessions.get(sessionId)) {
        throw new AevraToolError('UNAUTHORIZED', 'Unknown Aevra session');
      }
      return runLocalCodeMode(args, () => {
        const current = sessions.previewWorkspaceAccess(sessionId);
        if (!current) throw new AevraToolError('UNAUTHORIZED', 'Unknown Aevra session');
        return {
          ...current,
          fileReadToolVisible:
            resolveToolAvailability('file_read_many', disabledToolNames(settings), profile) ===
            'allowed',
        };
      });
    },
  };
}

export type LocalCodeMode = ReturnType<typeof createLocalCodeMode>;
