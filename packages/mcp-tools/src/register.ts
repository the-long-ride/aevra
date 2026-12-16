import { advertisedToolDefinitions } from './registry-advertised.js';
import { AevraToolError, asToolError } from './errors.js';
import { splitImageContent, type McpImageBlock } from './mcp-image-content.js';
import {
  assertToolAvailable,
  filterAvailableTools,
  serviceDisabledTools,
} from './tool-switches.js';
import { shapeToolResult } from './result-shaper/shape.js';
import type { McpToolService } from './service.js';
import {
  isGroupEnabled,
  toolGroupOf,
  type ConnectorProfile,
  type ResultFormat,
} from './tool-groups.js';

function structuredContent(value: any, protocolVersion?: string) {
  if (protocolVersion === '2026-07-28') return value;
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value
    : { result: value };
}

function toolEnvelope(
  data: unknown,
  protocolVersion: string | undefined,
  format: ResultFormat | undefined,
  images: McpImageBlock[] = [],
) {
  const structured = format === 'text' ? undefined : structuredContent(data, protocolVersion);
  const text =
    format === 'structured' && structured !== undefined
      ? 'See structuredContent.'
      : JSON.stringify(data);
  return {
    content: [{ type: 'text', text }, ...images],
    ...(structured !== undefined ? { structuredContent: structured } : {}),
  };
}

interface RpcOptions {
  profile?: ConnectorProfile | undefined;
  resolveProfile?: (() => ConnectorProfile | undefined) | undefined;
  signal?: AbortSignal | undefined;
  requireCredential?: (() => void) | undefined;
  deliveryGuard?: ((check: () => void) => void) | undefined;
  onSaved?: ((savedChars: number, savedTokens: number) => void) | undefined;
}

export async function handleJsonRpc(
  service: McpToolService,
  sessionId: string,
  body: any,
  protocolVersion?: string,
  options: RpcOptions = {},
) {
  const id = body?.id ?? null;
  const liveProfile = options.resolveProfile ?? (() => options.profile);
  try {
    if (body?.method === 'ping') return { jsonrpc: '2.0', id, result: {} };
    if (body?.method === 'tools/list') {
      const groups = options.profile?.toolGroups;
      const hasUpstreamOverride = Boolean(
        options.profile?.enabledTools?.some((name) => toolGroupOf(name) === 'upstream'),
      );
      const upstream =
        isGroupEnabled('upstream', groups) || hasUpstreamOverride
          ? ((await (service as any).upstreamToolDefinitions?.()) ?? [])
          : [];
      const current = liveProfile();
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools: filterAvailableTools(
            [
              ...advertisedToolDefinitions(),
              ...(service.localCodeMode?.tools(current) ?? []),
              ...upstream,
            ],
            serviceDisabledTools(service),
            current,
          ),
        },
      };
    }
    if (body?.method === 'resources/list')
      return {
        jsonrpc: '2.0',
        id,
        result: {
          resources: (service as any).resourcesList
            ? (await (service as any).resourcesList(sessionId)).resources
            : [],
        },
      };
    if (body?.method === 'resources/read') {
      try {
        return {
          jsonrpc: '2.0',
          id,
          result: await (service as any).resourceRead(sessionId, String(body.params?.uri ?? '')),
        };
      } catch (e) {
        const x = asToolError(e);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  error: { code: x.code, message: x.message, details: x.details },
                }),
              },
            ],
          },
        };
      }
    }
    if (body?.method === 'prompts/list')
      return {
        jsonrpc: '2.0',
        id,
        result: {
          prompts: (service as any).promptsList
            ? (await (service as any).promptsList()).prompts
            : [],
        },
      };
    if (body?.method === 'prompts/get') {
      try {
        return {
          jsonrpc: '2.0',
          id,
          result: await (service as any).promptGet(
            sessionId,
            String(body.params?.name ?? ''),
            body.params?.arguments ?? {},
          ),
        };
      } catch (e) {
        const x = asToolError(e);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  error: { code: x.code, message: x.message, details: x.details },
                }),
              },
            ],
          },
        };
      }
    }
    if (body?.method === 'tools/call') {
      const name = String(body.params?.name ?? ''),
        args = body.params?.arguments ?? {};
      assertToolAvailable(name, serviceDisabledTools(service), options.profile);
      if ((name === 'code_mode' || name === 'code_mode_search') && !service.localCodeMode) {
        throw new AevraToolError('TOOL_DISABLED', 'Local Code Mode is off for this connection.');
      }
      const raw =
        name === 'code_mode'
          ? await service.localCodeMode.call(
              sessionId,
              args,
              liveProfile,
              options.signal,
              options.deliveryGuard,
              options.requireCredential,
            )
          : name === 'code_mode_search'
            ? service.localCodeMode.search(sessionId, args, liveProfile())
            : await service.call(sessionId, name, args, options.profile);
      // Image blocks ride beside the result, never inside its text or structuredContent.
      const { data, images } = splitImageContent(raw);
      const shaped = shapeToolResult(name, args, data);
      if (shaped.savedChars || shaped.savedTokens)
        options.onSaved?.(shaped.savedChars, shaped.savedTokens);
      return {
        jsonrpc: '2.0',
        id,
        result: toolEnvelope(shaped.data, protocolVersion, options.profile?.resultFormat, images),
      };
    }
    return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
  } catch (e) {
    const x = asToolError(e);
    return {
      jsonrpc: '2.0',
      id,
      result: {
        isError: true,
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              error: { code: x.code, message: x.message, details: x.details },
            }),
          },
        ],
      },
    };
  }
}
