import { errorMessage } from '@fleet/lib-stable/errors/message'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

export const MCP_PROTOCOL_VERSION = '2024-11-05'

export interface McpJsonRpcRequest {
  readonly id?: number | string | undefined
  readonly jsonrpc: '2.0'
  readonly method: string
  readonly params?: Record<string, unknown> | undefined
}

export interface McpToolDefinition {
  readonly annotations?: Readonly<Record<string, boolean>> | undefined
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
  readonly name: string
}

export interface McpToolResult {
  readonly content: ReadonlyArray<{
    readonly text: string
    readonly type: 'text'
  }>
  readonly isError?: boolean | undefined
}

export interface McpServerInfo {
  readonly name: string
  readonly version: string
}

export interface McpRequestHandlerOptions {
  readonly formatToolError?: ((error: unknown) => McpToolResult) | undefined
}

export interface McpRequestContext {
  readonly clientInfo?: Readonly<Record<string, unknown>> | undefined
  readonly signal: AbortSignal
}

const initializeClientInfo = new WeakMap<
  object,
  Readonly<Record<string, unknown>>
>()

export function getMcpClientInfo(
  context: McpRequestContext | undefined,
): Readonly<Record<string, unknown>> | undefined {
  return context === undefined ? undefined : initializeClientInfo.get(context)
}

export type McpJsonRpcResponse = Record<string, unknown>
export type McpRequestHandler = (
  value: unknown,
  context?: McpRequestContext | undefined,
) => Promise<McpJsonRpcResponse | undefined>

function isRequestId(value: unknown): value is number | string {
  return (
    typeof value === 'string' ||
    (typeof value === 'number' &&
      Number.isFinite(value) &&
      Number.isSafeInteger(value))
  )
}

export function isMcpJsonRpcRequest(
  value: unknown,
): value is McpJsonRpcRequest {
  if (!isPlainObject(value)) {
    return false
  }
  if (value['jsonrpc'] !== '2.0' || typeof value['method'] !== 'string') {
    return false
  }
  if (Object.hasOwn(value, 'id') && !isRequestId(value['id'])) {
    return false
  }
  return value['params'] === undefined || isPlainObject(value['params'])
}

export function mcpRpcError(
  code: number,
  message: string,
  // oxlint-disable-next-line keel/prefer-undefined-over-null -- JSON-RPC requires null when the request ID is unknown.
  id: number | string | null = null,
): McpJsonRpcResponse {
  return { __proto__: null, error: { code, message }, id, jsonrpc: '2.0' }
}

function defaultToolError(error: unknown): McpToolResult {
  return {
    content: [{ text: errorMessage(error), type: 'text' }],
    isError: true,
  }
}

function areInitializeParamsValid(
  params: Record<string, unknown> | undefined,
): boolean {
  const clientInfo = params?.['clientInfo']
  return Boolean(
    params &&
    typeof params['protocolVersion'] === 'string' &&
    isPlainObject(params['capabilities']) &&
    isPlainObject(clientInfo) &&
    typeof clientInfo['name'] === 'string' &&
    typeof clientInfo['version'] === 'string',
  )
}

function readClientInfo(
  params: Record<string, unknown> | undefined,
): Readonly<Record<string, unknown>> | undefined {
  const clientInfo = params?.['clientInfo']
  return isPlainObject(clientInfo) ? clientInfo : undefined
}

function parseToolCall(
  params: Record<string, unknown> | undefined,
  toolNames: ReadonlySet<string>,
): { args: Record<string, unknown>; name: string } | undefined {
  const name = params?.['name']
  const suppliedArgs = params?.['arguments']
  if (
    typeof name !== 'string' ||
    !toolNames.has(name) ||
    (suppliedArgs !== undefined && !isPlainObject(suppliedArgs))
  ) {
    return undefined
  }
  return { args: suppliedArgs ?? {}, name }
}

export function createMcpRequestHandler(
  serverInfo: McpServerInfo,
  tools: readonly McpToolDefinition[],
  callTool: (
    name: string,
    args: Record<string, unknown>,
    context?: McpRequestContext | undefined,
  ) => McpToolResult | Promise<McpToolResult>,
  options?: McpRequestHandlerOptions | undefined,
): McpRequestHandler {
  const { formatToolError = defaultToolError } = {
    __proto__: null,
    ...options,
  } as McpRequestHandlerOptions
  const toolNames = new Set(tools.map(tool => tool.name))
  return async (value, context) => {
    if (!isMcpJsonRpcRequest(value)) {
      return mcpRpcError(-32_600, 'Invalid JSON-RPC request.')
    }
    const { id, method, params } = value
    if (id === undefined) {
      return undefined
    }
    if (method === 'initialize') {
      if (!areInitializeParamsValid(params)) {
        return mcpRpcError(-32_602, 'Invalid initialize parameters.', id)
      }
      const clientInfo = readClientInfo(params)
      if (context && clientInfo) {
        initializeClientInfo.set(context, clientInfo)
      }
      return {
        __proto__: null,
        id,
        jsonrpc: '2.0',
        result: {
          capabilities: { tools: {} },
          protocolVersion: MCP_PROTOCOL_VERSION,
          serverInfo,
        },
      }
    }
    if (method === 'ping') {
      return { __proto__: null, id, jsonrpc: '2.0', result: {} }
    }
    if (method === 'tools/list') {
      return { __proto__: null, id, jsonrpc: '2.0', result: { tools } }
    }
    if (method === 'tools/call') {
      const toolCall = parseToolCall(params, toolNames)
      if (!toolCall) {
        return mcpRpcError(-32_602, 'Invalid tool call parameters.', id)
      }
      try {
        return {
          __proto__: null,
          id,
          jsonrpc: '2.0',
          result: await callTool(toolCall.name, toolCall.args, context),
        }
      } catch (error) {
        return {
          __proto__: null,
          id,
          jsonrpc: '2.0',
          result: formatToolError(error),
        }
      }
    }
    return mcpRpcError(-32_601, `method not found: ${method}`, id)
  }
}
