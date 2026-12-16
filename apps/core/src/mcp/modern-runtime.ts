import type { IncomingMessage, ServerResponse } from 'node:http';
import type { VerifiedRemoteIdentity } from '../auth/cloudflare.js';
import type { AevraOAuthService } from '../auth/oauth.js';
import { handleJsonRpc } from '../../../../packages/mcp-tools/src/register.js';
import type { ConnectorProfile } from '../../../../packages/mcp-tools/src/tool-groups.js';
import { codeModeCredential, codeModeDelivery } from './code-mode-delivery.js';
import { responseFailed, type UsageMeter } from '../usage/usage-meter.js';
import type { McpActivityRecorder } from './activity-recorder.js';
import type { McpDiagnostics } from './diagnostics.js';
import { remoteIp, sendJsonBody } from './http-response.js';
import {
  MODERN_PROTOCOL_VERSION,
  ModernProtocolError,
  decorateModernResult,
  modernDiscoverResult,
  validateModernRequest,
} from './modern-protocol.js';
import {
  estimatedTokens,
  resolveMetadataCacheKey,
  sendCachedJsonRpcResponse,
  type McpResponseCache,
} from './response-cache.js';
import { isJsonRpcNotification, sendAcceptedNotification } from './transport-policy.js';

interface ModernRuntime {
  sessions: any;
  service: any;
}
export interface McpHookEmitter {
  emit(event: string, context: Record<string, unknown>, payload: unknown): Promise<any> | any;
}
interface ModernRuntimeDependencies {
  /** Honor forwarded client-IP headers because a trusted proxy was declared. */
  trustForwardedClientIp?: boolean;
  runtime: ModernRuntime;
  diagnostics: McpDiagnostics;
  activity: McpActivityRecorder;
  hooks?: McpHookEmitter;
  oauth?: AevraOAuthService;
  usage?: UsageMeter | undefined;
  connectorProfile?: ((actor: string) => ConnectorProfile | undefined) | undefined;
  /** Per-actor text for the connect handshake, e.g. the connector notes notice. */
  connectNotice?: ((actor: string) => string | null) | undefined;
  responseCache?: McpResponseCache | undefined;
}
function runtimeHooks(deps: ModernRuntimeDependencies): McpHookEmitter | undefined {
  const service = deps.runtime.service as any;
  return deps.hooks ?? service?.hooks ?? service?.inner?.hooks;
}
async function emitHook(
  hooks: McpHookEmitter | undefined,
  event: string,
  context: Record<string, unknown>,
  payload: unknown,
) {
  if (!hooks) return payload;
  const result = await hooks.emit(event, context, payload);
  if (result?.blocked) {
    const error = new Error(result.reason || `Hook blocked ${event}`);
    (error as any).code = 'HOOK_BLOCKED';
    throw error;
  }
  return result && Object.prototype.hasOwnProperty.call(result, 'payload')
    ? result.payload
    : payload;
}
interface ResponseDelivery {
  req: IncomingMessage;
  /** Receives the final serialized body once the before_response hook has run. */
  onBody: (body: string, result?: unknown) => void;
  beforeSend?: (result: unknown) => unknown;
}
async function sendHookedResponse(
  res: ServerResponse,
  hooks: McpHookEmitter | undefined,
  context: Record<string, unknown>,
  status: number,
  payload: unknown,
  delivery?: ResponseDelivery,
) {
  const hooked = await emitHook(hooks, 'before_response', context, payload);
  const effective = delivery?.beforeSend ? delivery.beforeSend(hooked) : hooked;
  const body = JSON.stringify(effective) ?? '';
  delivery?.onBody(body, effective);
  await sendJsonBody(res, status, body, delivery?.beforeSend ? undefined : delivery?.req);
  await emitHook(hooks, 'response_finished', context, effective);
}

export async function handleModernRuntimeRequest(
  req: IncomingMessage,
  res: ServerResponse,
  identity: VerifiedRemoteIdentity,
  body: any,
  deps: ModernRuntimeDependencies,
) {
  const hooks = runtimeHooks(deps);
  const context: Record<string, unknown> = {
    actor: identity.actor,
    subject: identity.subject,
    ...(identity.connectionId ? { connectionId: identity.connectionId } : {}),
    protocolVersion: MODERN_PROTOCOL_VERSION,
    method: body?.method,
  };
  await emitHook(hooks, 'request_received', context, body);
  try {
    validateModernRequest(req, body);
  } catch (error) {
    if (error instanceof ModernProtocolError) {
      await sendHookedResponse(res, hooks, context, 400, {
        jsonrpc: '2.0',
        id: body?.id ?? null,
        error: {
          code: error.code,
          message: error.message,
          ...(error.data ? { data: error.data } : {}),
        },
      });
      return;
    }
    throw error;
  }
  if (isJsonRpcNotification(body)) {
    sendAcceptedNotification(res);
    return;
  }
  if (body?.method === 'server/discover') {
    const notice = deps.connectNotice?.(identity.actor);
    const cacheKey = deps.responseCache
      ? await resolveMetadataCacheKey({
          mode: 'modern',
          method: 'server/discover',
          protocolVersion: MODERN_PROTOCOL_VERSION,
          actor: identity.actor,
          issuer: deps.oauth?.issuer,
          connectNotice: notice,
        })
      : null;
    if (cacheKey && deps.responseCache && !hooks) {
      const entry =
        deps.responseCache.get(cacheKey) ??
        deps.responseCache.set(cacheKey, modernDiscoverResult(deps.oauth?.issuer, notice));
      await sendCachedJsonRpcResponse(req, res, deps.responseCache, entry, body.id);
      return;
    }
    await sendHookedResponse(res, hooks, context, 200, {
      jsonrpc: '2.0',
      id: body.id ?? null,
      result: modernDiscoverResult(deps.oauth?.issuer, notice),
    });
    return;
  }
  const clientIp = remoteIp(req, deps.trustForwardedClientIp === true);
  const resolution = deps.runtime.sessions.getOrCreateForIdentity?.(identity, clientIp);
  const session = resolution?.session ?? deps.runtime.sessions.create(identity, clientIp);
  const mode =
    resolution?.mode ??
    (resolution ? (resolution.created === true ? 'created' : 'existing') : 'created');
  context.sessionId = session.id;
  const hookPayload = {
    sessionId: session.id,
    ...(identity.connectionId ? { connectionId: identity.connectionId } : {}),
  };
  if (mode === 'created') {
    await emitHook(hooks, 'session_start', context, hookPayload);
    await emitHook(hooks, 'session_connect', context, hookPayload);
  } else {
    await emitHook(hooks, 'session_reconnect', context, hookPayload);
  }
  deps.runtime.sessions.touch?.(session.id);
  deps.diagnostics.recordIdentity(identity.actor, session.id);
  if (body?.method === 'tools/call')
    deps.diagnostics.recordToolCall(body?.params?.name, session.id);
  const input = body?.method === 'tools/call' ? body?.params?.arguments : body?.params;
  const activity = deps.activity.begin(
    identity.actor,
    session.id,
    body?.method,
    body?.params?.name,
    input,
  );
  const usage = deps.usage;
  const token = usage?.begin(identity.actor, body?.method, body?.params?.name, input);
  let savedTokens = 0;
  const profile = deps.connectorProfile?.(identity.actor);
  const fence = codeModeDelivery(body, res, codeModeCredential(identity, req, deps.oauth));
  try {
    const cacheKey = deps.responseCache
      ? await resolveMetadataCacheKey({
          mode: 'modern',
          method: String(body?.method ?? ''),
          protocolVersion: MODERN_PROTOCOL_VERSION,
          actor: identity.actor,
          profile,
          service: deps.runtime.service,
        })
      : null;
    const cached = cacheKey ? deps.responseCache!.get(cacheKey) : null;
    if (cached) {
      if (!hooks) {
        await sendCachedJsonRpcResponse(
          req,
          res,
          deps.responseCache!,
          cached,
          body?.id,
          (text, notMod) => {
            deps.activity.finish(
              activity,
              notMod
                ? { notModified: true, etag: cached.etag }
                : { jsonrpc: '2.0', id: body?.id ?? null, result: cached.result },
            );
            if (usage && token) {
              usage.finish(token, text, {
                savedTokens: notMod ? estimatedTokens(notMod) : savedTokens,
                failed: false,
              });
            }
          },
        );
        return;
      }

      const rpcResult = { jsonrpc: '2.0', id: body?.id ?? null, result: cached.result };
      res.setHeader('etag', cached.etag);
      deps.activity.finish(activity, rpcResult);
      await sendHookedResponse(res, hooks, context, 200, rpcResult, {
        req,
        onBody: (text) => {
          if (usage && token) usage.finish(token, text, { savedTokens, failed: false });
        },
      });
      return;
    }

    const raw = await handleJsonRpc(
      deps.runtime.service,
      session.id,
      body,
      MODERN_PROTOCOL_VERSION,
      {
        profile,
        resolveProfile: deps.connectorProfile && (() => deps.connectorProfile?.(identity.actor)),
        signal: fence?.signal,
        deliveryGuard: fence?.guard,
        requireCredential: fence?.requireCredential,
        onSaved: (_chars, tokens) => {
          savedTokens += tokens;
        },
      },
    );
    const result = decorateModernResult(raw, body?.method, deps.oauth?.issuer, body?.params?.name);
    if (!fence) deps.activity.finish(activity, result);

    if (
      cacheKey &&
      deps.responseCache &&
      result?.result &&
      !result.error &&
      !result.result?.isError
    ) {
      const entry = deps.responseCache.set(cacheKey, result.result);
      if (!hooks) {
        await sendCachedJsonRpcResponse(
          req,
          res,
          deps.responseCache,
          entry,
          body?.id,
          (text, notMod) => {
            if (usage && token) {
              usage.finish(token, text, {
                savedTokens: notMod ? estimatedTokens(notMod) : savedTokens,
                failed: false,
              });
            }
          },
        );
        return;
      }
      res.setHeader('etag', entry.etag);
    }

    await sendHookedResponse(res, hooks, context, 200, result, {
      req,
      ...(fence ? { beforeSend: fence.beforeSend } : {}),
      onBody: (text, effective) => {
        if (fence) deps.activity.finish(activity, effective);
        if (usage && token)
          usage.finish(token, text, { savedTokens, failed: responseFailed(effective) });
      },
    });
  } catch (error) {
    deps.activity.fail(activity, error);
    if (usage && token) usage.fail(token);
    await emitHook(hooks, 'response_failed', context, {
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  } finally {
    fence?.dispose();
  }
}
