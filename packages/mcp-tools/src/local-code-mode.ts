import type { SessionManager } from '../../../apps/core/src/sessions/session-manager.js';
import type { SettingsReader } from './service-types.js';
import type { ConnectorProfile } from './tool-groups.js';
import { AevraToolError } from './errors.js';
import { disabledToolNames, resolveToolAvailability } from './tool-switches.js';
import { bundledCodeModeRunner } from './code-mode-package.js';
import { runCodeMode, type CodeModeLaunch } from './code-mode-runner.js';

const MAX_CODE = 16 * 1024;
const MAX_RUNS = 2;
const active = new Set<string>();
const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const capabilities = [
  {
    name: 'aevra_status',
    signature:
      'aevra_status(args: Record<string, never>): Promise<{ ready: true; workspaceCount: number }>',
    description: 'Read readiness and active workspace count for this session.',
  },
  {
    name: 'workspace_lease_summary',
    signature:
      "workspace_lease_summary(args: Record<string, never>): Promise<{ workspaceCount: number; selection: 'none' | 'single' | 'multiple'; fileReadGrantCount: number; fileReadToolVisible: boolean }>",
    description:
      'Read aggregate active lease selection and file-read grant/tool visibility. Does not read files.',
  },
];
const methods = capabilities.map(({ name }) => name);
const codeExample =
  'const w = await tools.workspace_lease_summary({}); if (w.fileReadGrantCount === 0) return false; return (await tools.aevra_status({})).ready;';
export const LOCAL_CODE_MODE_TOOL = {
  name: 'code_mode',
  description:
    'Run JavaScript in an isolated local sandbox. Use tools.<method>(args) and return only the needed JSON result. Use code_mode_search for available read capabilities. No imports, host resources, or writes.',
  inputSchema: {
    type: 'object',
    required: ['code'],
    properties: { code: { type: 'string', minLength: 1, maxLength: MAX_CODE } },
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    required: ['result'],
    properties: { result: {} },
    additionalProperties: false,
  },
  annotations: readOnly,
};
export const LOCAL_CODE_MODE_SEARCH = {
  name: 'code_mode_search',
  description: 'Find typed read capabilities and an example for local Code Mode.',
  inputSchema: {
    type: 'object',
    properties: { query: { type: 'string', maxLength: 120 } },
    additionalProperties: false,
  },
  annotations: readOnly,
};

function record(args: unknown): Record<string, unknown> {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw new AevraToolError('INVALID_REQUEST', 'Code Mode: expected a JSON object.');
  }
  return args as Record<string, unknown>;
}

export function createLocalCodeMode(
  sessions: Pick<SessionManager, 'get' | 'previewWorkspaceAccess'>,
  settings?: SettingsReader,
  launcher: () => CodeModeLaunch | undefined = bundledCodeModeRunner,
  execute: typeof runCodeMode = runCodeMode,
) {
  const enabled = () =>
    settings?.get<{ codeModeEnabled?: unknown }>('execution.settings', {})?.codeModeEnabled ===
    true;
  function available(profile?: ConnectorProfile) {
    return (
      enabled() &&
      resolveToolAvailability(LOCAL_CODE_MODE_TOOL.name, disabledToolNames(settings), profile) ===
        'allowed'
    );
  }
  function discoveryAllowed(profile?: ConnectorProfile) {
    return (
      resolveToolAvailability(LOCAL_CODE_MODE_SEARCH.name, disabledToolNames(settings), profile) ===
      'allowed'
    );
  }
  function requireAccess(sessionId: string, profile?: ConnectorProfile) {
    if (!available(profile)) {
      throw new AevraToolError('TOOL_DISABLED', 'Local Code Mode is off for this connection.');
    }
    const session = sessions.get(sessionId);
    if (!session) throw new AevraToolError('UNAUTHORIZED', 'Unknown Aevra session');
    return session;
  }
  function requireRunner() {
    const launch = launcher();
    if (!launch)
      throw new AevraToolError('TOOL_DISABLED', 'Local Code Mode sandbox is not installed.');
    return launch;
  }
  function snapshot(sessionId: string, profile?: ConnectorProfile) {
    const current = sessions.previewWorkspaceAccess(sessionId);
    if (!current) throw new AevraToolError('UNAUTHORIZED', 'Unknown Aevra session');
    const { revision, ...aggregate } = current;
    return {
      revision,
      view: {
        ...aggregate,
        fileReadToolVisible:
          resolveToolAvailability('file_read_many', disabledToolNames(settings), profile) ===
          'allowed',
      },
    };
  }
  return {
    enabled: () => enabled() && !!launcher(),
    tools(profile?: ConnectorProfile) {
      if (!available(profile) || !launcher()) return [];
      return [LOCAL_CODE_MODE_TOOL, ...(discoveryAllowed(profile) ? [LOCAL_CODE_MODE_SEARCH] : [])];
    },
    search(sessionId: string, args: unknown, profile?: ConnectorProfile) {
      requireAccess(sessionId, profile);
      requireRunner();
      if (!discoveryAllowed(profile)) {
        throw new AevraToolError(
          'TOOL_DISABLED',
          'Code Mode discovery is off for this connection.',
        );
      }
      const input = record(args);
      if (
        Object.keys(input).some((key) => key !== 'query') ||
        (input.query !== undefined && (typeof input.query !== 'string' || input.query.length > 120))
      ) {
        throw new AevraToolError('INVALID_REQUEST', 'Code Mode: invalid query.');
      }
      const query = String(input.query ?? '')
        .trim()
        .toLowerCase()
        .split(/\s+/);
      return {
        capabilities: capabilities.filter((tool) =>
          query.every((term) => (tool.name + ' ' + tool.description).toLowerCase().includes(term)),
        ),
        example: codeExample,
      };
    },
    async call(
      sessionId: string,
      args: unknown,
      profile?: ConnectorProfile | (() => ConnectorProfile | undefined),
      signal?: AbortSignal,
      deliveryGuard?: (check: () => void) => void,
      requireCredential?: () => void,
    ) {
      const resolveProfile = () => (typeof profile === 'function' ? profile() : profile);
      requireCredential?.();
      const session = requireAccess(sessionId, resolveProfile());
      const launch = requireRunner();
      const input = record(args);
      if (
        Object.keys(input).length !== 1 ||
        !Object.hasOwn(input, 'code') ||
        typeof input.code !== 'string' ||
        !input.code.trim() ||
        Buffer.byteLength(input.code) > MAX_CODE
      ) {
        throw new AevraToolError('INVALID_REQUEST', 'Code Mode: expected one bounded code string.');
      }
      if (active.size >= MAX_RUNS || active.has(sessionId)) {
        throw new AevraToolError('INVALID_REQUEST', 'Code Mode: another sandbox is running.');
      }
      active.add(sessionId);
      let observed: string | undefined;
      let invalidated = false;
      const identity = [session.actor, session.subject, session.connectionId];
      function check() {
        try {
          requireCredential?.();
          const liveProfile = resolveProfile();
          const current = requireAccess(sessionId, liveProfile);
          if (
            signal?.aborted ||
            invalidated ||
            JSON.stringify([current.actor, current.subject, current.connectionId]) !==
              JSON.stringify(identity)
          ) {
            throw new AevraToolError('UNAUTHORIZED', 'Code Mode session changed.');
          }
          const { view, revision } = snapshot(sessionId, liveProfile);
          const key = JSON.stringify([revision, view]);
          if (observed !== undefined && observed !== key) {
            throw new AevraToolError('UNAUTHORIZED', 'Code Mode workspace access changed.');
          }
          return { key, view };
        } catch (error) {
          invalidated = true;
          throw error;
        }
      }
      try {
        const result = await execute({
          launch,
          methods,
          code: input.code,
          ...(signal ? { signal } : {}),
          async call(method, methodArgs, signal) {
            if (signal.aborted || Object.keys(methodArgs).length || !methods.includes(method)) {
              throw new AevraToolError('INVALID_REQUEST', 'Code Mode: read unavailable.');
            }
            const { key, view } = check();
            observed = key;
            return method === 'aevra_status'
              ? { ready: true, workspaceCount: view.workspaceCount }
              : view;
          },
        });
        check();
        deliveryGuard?.(check);
        return { result };
      } finally {
        active.delete(sessionId);
      }
    },
  };
}
export type LocalCodeMode = ReturnType<typeof createLocalCodeMode>;
