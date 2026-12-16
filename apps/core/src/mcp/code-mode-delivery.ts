import type { IncomingMessage, ServerResponse } from 'node:http';

import type { VerifiedRemoteIdentity } from '../auth/cloudflare.js';
import type { AevraOAuthService } from '../auth/oauth.js';
import { AevraToolError } from '../../../../packages/mcp-tools/src/errors.js';
import { bearerToken } from './http-response.js';

/** Recheck expiry for every auth scheme, and exact token revocation for local OAuth. */
export function codeModeCredential(
  identity: VerifiedRemoteIdentity,
  request: IncomingMessage,
  oauth?: AevraOAuthService,
) {
  const expires = Date.parse(identity.expiresAt);
  const token =
    oauth &&
    identity.issuer === oauth.issuer &&
    identity.audience === oauth.resource &&
    bearerToken(request);
  return () =>
    Number.isFinite(expires) &&
    expires > Date.now() &&
    (!token || oauth?.isAccessTokenCurrent(token, identity) === true);
}

/** Keep the opt-in read fence live through protocol hooks, until bytes are written. */
export function codeModeDelivery(body: any, response: ServerResponse, credential?: () => boolean) {
  if (body?.method !== 'tools/call' || body.params?.name !== 'code_mode') return undefined;
  const controller = new AbortController();
  const close = () => controller.abort();
  response.once?.('close', close);
  if (response.destroyed) close();
  let validate: (() => void) | undefined;
  const requireCredential = () => {
    if (controller.signal.aborted || (credential && !credential())) {
      throw new AevraToolError('UNAUTHORIZED', 'Code Mode credential expired or was revoked.');
    }
  };
  return {
    signal: controller.signal,
    requireCredential,
    guard(callback: () => void) {
      validate = callback;
    },
    beforeSend(result: unknown) {
      try {
        if (validate) {
          requireCredential();
          validate();
        }
        return result;
      } catch {
        return {
          jsonrpc: '2.0',
          id: body.id ?? null,
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  error: { code: 'UNAUTHORIZED', message: 'Code Mode access changed.' },
                }),
              },
            ],
          },
        };
      }
    },
    dispose() {
      response.off?.('close', close);
    },
  };
}
