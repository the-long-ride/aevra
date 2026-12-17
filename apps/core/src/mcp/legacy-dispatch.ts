import type { IncomingMessage, ServerResponse } from 'node:http';
import type { VerifiedRemoteIdentity } from '../auth/cloudflare.js';
import { handleJsonRpc } from '../../../../packages/mcp-tools/src/register.js';
import type { ConnectorProfile } from '../../../../packages/mcp-tools/src/tool-groups.js';
import { codeModeCredential, codeModeDelivery } from './code-mode-delivery.js';
import { responseFailed, type UsageMeter } from '../usage/usage-meter.js';
import type { McpActivityRecorder } from './activity-recorder.js';
import type { McpDiagnostics } from './diagnostics.js';
import { sendJson, sendJsonBody } from './http-response.js';
import {
  estimatedTokens,
  resolveMetadataCacheKey,
  sendCachedJsonRpcResponse,
  type McpResponseCache,
} from './response-cache.js';

export interface LegacyRpcDeps {
  service: any;
  diagnostics: McpDiagnostics;
  activity: McpActivityRecorder;
  usage?: UsageMeter | undefined;
  connectorProfile?: ((actor: string) => ConnectorProfile | undefined) | undefined;
  responseCache?: McpResponseCache | undefined;
  codeModeIdentity?: {
    identity: VerifiedRemoteIdentity;
    oauth?: import('../auth/oauth.js').AevraOAuthService | undefined;
  };
}

export function sameSessionIdentity(
  sessions: any,
  sessionId: string,
  identity: VerifiedRemoteIdentity,
): boolean {
  const session = sessions?.get(sessionId);
  return Boolean(
    session && session.actor === identity.actor && session.subject === identity.subject,
  );
}

export function disconnectLegacySession(
  sessions: any,
  diagnostics: McpDiagnostics,
  activity: McpActivityRecorder,
  res: ServerResponse,
  sessionId: string | undefined,
  identity: VerifiedRemoteIdentity,
) {
  if (!sessionId) {
    sendJson(res, 400, { error: 'MCP session id required' });
    return;
  }
  if (!sameSessionIdentity(sessions, sessionId, identity)) {
    sendJson(res, 404, { error: 'MCP session not found' });
    return;
  }
  diagnostics.recordIdentity(identity.actor, sessionId);
  activity.session(identity.actor, sessionId, 'disconnect');
  sessions.disconnect(sessionId);
  res.statusCode = 204;
  res.end();
}

/** Dispatches one JSON-RPC request on a legacy (session-header) connection. */
export async function runLegacyRpc(
  deps: LegacyRpcDeps,
  req: IncomingMessage,
  res: ServerResponse,
  actor: string,
  sessionId: string,
  body: any,
) {
  if (body?.method === 'tools/call') {
    deps.diagnostics.recordToolCall(body?.params?.name, sessionId);
  }
  const input = body?.method === 'tools/call' ? body?.params?.arguments : body?.params;
  const activity = deps.activity.begin(actor, sessionId, body?.method, body?.params?.name, input);
  const usage = deps.usage;
  const token = usage?.begin(actor, body?.method, body?.params?.name, input);
  let savedTokens = 0;
  const profile = deps.connectorProfile?.(actor);
  const authorization = deps.codeModeIdentity;
  const credential =
    authorization && codeModeCredential(authorization.identity, req, authorization.oauth);
  const fence = codeModeDelivery(body, res, credential);
  try {
    const cacheKey = deps.responseCache
      ? await resolveMetadataCacheKey({
          mode: 'legacy',
          method: String(body?.method ?? ''),
          protocolVersion: 'legacy',
          actor,
          profile,
          service: deps.service,
        })
      : null;
    const cached = cacheKey ? deps.responseCache!.get(cacheKey) : null;
    if (cached) {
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

    const rpcResult = await handleJsonRpc(deps.service, sessionId, body, undefined, {
      profile,
      resolveProfile: deps.connectorProfile && (() => deps.connectorProfile?.(actor)),
      signal: fence?.signal,
      deliveryGuard: fence?.guard,
      requireCredential: fence?.requireCredential,
      onSaved: (_chars, tokens) => {
        savedTokens += tokens;
      },
    });
    const result = fence ? (fence.beforeSend(rpcResult) as typeof rpcResult) : rpcResult;
    deps.activity.finish(activity, result);
    if (
      cacheKey &&
      deps.responseCache &&
      result &&
      !result.error &&
      result.result !== undefined &&
      !result.result?.isError
    ) {
      const entry = deps.responseCache.set(cacheKey, result.result);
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
    const text = JSON.stringify(result);
    if (usage && token) usage.finish(token, text, { savedTokens, failed: responseFailed(result) });
    await sendJsonBody(res, 200, text, fence ? undefined : req);
  } catch (error) {
    deps.activity.fail(activity, error);
    if (usage && token) usage.fail(token);
    throw error;
  } finally {
    fence?.dispose();
  }
}
