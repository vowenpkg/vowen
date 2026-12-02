import assert from 'node:assert/strict'
import test from 'node:test'

import {
  MCP_PROTOCOL_VERSION,
  createMcpRequestHandler,
  getMcpClientInfo,
  isMcpJsonRpcRequest,
  mcpRpcError,
} from '../../../../.vowen/scripts/mcp/protocol.mts'
import type {
  McpRequestContext,
  McpToolDefinition,
} from '../../../../.vowen/scripts/mcp/protocol.mts'

const SAMPLE_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'echo',
    description: 'Echoes input text.',
    inputSchema: { type: 'object' },
  },
]

const SERVER_INFO = { name: 'test-mcp', version: '1.0.0' }

test('isMcpJsonRpcRequest validates JSON-RPC 2.0 request shapes', () => {
  assert.equal(isMcpJsonRpcRequest(null), false)
  assert.equal(isMcpJsonRpcRequest('ping'), false)
  assert.equal(isMcpJsonRpcRequest([]), false)
  assert.equal(isMcpJsonRpcRequest(new Date()), false)

  assert.equal(isMcpJsonRpcRequest({ jsonrpc: '1.0', method: 'ping' }), false)
  assert.equal(isMcpJsonRpcRequest({ jsonrpc: '2.0', method: 42 }), false)

  assert.equal(
    isMcpJsonRpcRequest({ jsonrpc: '2.0', method: 'ping', id: undefined }),
    false,
  )
  assert.equal(
    isMcpJsonRpcRequest({ jsonrpc: '2.0', method: 'ping', id: null }),
    false,
  )
  assert.equal(
    isMcpJsonRpcRequest({ jsonrpc: '2.0', method: 'ping', id: 1.5 }),
    false,
  )
  assert.equal(
    isMcpJsonRpcRequest({
      jsonrpc: '2.0',
      method: 'ping',
      id: Number.MAX_SAFE_INTEGER + 1,
    }),
    false,
  )
  assert.equal(
    isMcpJsonRpcRequest({ jsonrpc: '2.0', method: 'ping', params: [] }),
    false,
  )
  assert.equal(
    isMcpJsonRpcRequest({ jsonrpc: '2.0', method: 'ping', params: 'bad' }),
    false,
  )

  assert.equal(isMcpJsonRpcRequest({ jsonrpc: '2.0', method: 'ping' }), true)
  assert.equal(
    isMcpJsonRpcRequest({ jsonrpc: '2.0', method: 'ping', id: 1 }),
    true,
  )
  assert.equal(
    isMcpJsonRpcRequest({
      jsonrpc: '2.0',
      method: 'ping',
      id: 'req-1',
      params: { a: 1 },
    }),
    true,
  )
})

test('mcpRpcError builds a null-prototype JSON-RPC error object', () => {
  const defaultErr = mcpRpcError(-32_600, 'Invalid')
  assert.equal(Object.getPrototypeOf(defaultErr), null)
  assert.deepEqual(
    { ...defaultErr },
    {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32_600, message: 'Invalid' },
    },
  )

  const idErr = mcpRpcError(-32_601, 'Not found', 'abc')
  assert.deepEqual(
    { ...idErr },
    {
      jsonrpc: '2.0',
      id: 'abc',
      error: { code: -32_601, message: 'Not found' },
    },
  )
})

test('getMcpClientInfo returns undefined without context or before initialize', () => {
  assert.equal(getMcpClientInfo(undefined), undefined)
  const controller = new AbortController()
  const context: McpRequestContext = { signal: controller.signal }
  assert.equal(getMcpClientInfo(context), undefined)
})

test('createMcpRequestHandler handles invalid requests, notifications, initialize, ping, tools/list, and unknown methods', async () => {
  const handler = createMcpRequestHandler(SERVER_INFO, SAMPLE_TOOLS, () => ({
    content: [{ type: 'text', text: 'ok' }],
  }))

  const invalid = await handler('not-an-object')
  assert.deepEqual(
    { ...invalid },
    {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32_600, message: 'Invalid JSON-RPC request.' },
    },
  )

  const notification = await handler({
    jsonrpc: '2.0',
    method: 'notifications/initialized',
  })
  assert.equal(notification, undefined)

  const invalidInitCases = [
    undefined,
    { capabilities: {}, clientInfo: { name: 'c', version: '1' } },
    {
      protocolVersion: MCP_PROTOCOL_VERSION,
      clientInfo: { name: 'c', version: '1' },
    },
    {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: 'bad',
    },
    {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 123, version: '1' },
    },
    {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'c', version: 123 },
    },
  ]

  for (const params of invalidInitCases) {
    const res = await handler({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params,
    })
    assert.deepEqual(
      { ...res },
      {
        jsonrpc: '2.0',
        id: 1,
        error: { code: -32_602, message: 'Invalid initialize parameters.' },
      },
    )
  }

  const controller = new AbortController()
  const context: McpRequestContext = { signal: controller.signal }
  const clientInfo = { name: 'claude', version: '2.0.0' }
  const initRes = await handler(
    {
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo,
      },
    },
    context,
  )
  assert.deepEqual(
    { ...initRes },
    {
      jsonrpc: '2.0',
      id: 2,
      result: {
        capabilities: { tools: {} },
        protocolVersion: MCP_PROTOCOL_VERSION,
        serverInfo: SERVER_INFO,
      },
    },
  )
  assert.deepEqual(getMcpClientInfo(context), clientInfo)

  // Also succeeds without context.
  const initNoCtx = await handler({
    jsonrpc: '2.0',
    id: 3,
    method: 'initialize',
    params: {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo,
    },
  })
  assert.equal(initNoCtx?.['id'], 3)

  const pingRes = await handler({ jsonrpc: '2.0', id: 4, method: 'ping' })
  assert.deepEqual({ ...pingRes }, { jsonrpc: '2.0', id: 4, result: {} })

  const listRes = await handler({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/list',
  })
  assert.deepEqual(
    { ...listRes },
    { jsonrpc: '2.0', id: 5, result: { tools: SAMPLE_TOOLS } },
  )

  const unknownRes = await handler({
    jsonrpc: '2.0',
    id: 6,
    method: 'resources/list',
  })
  assert.deepEqual(
    { ...unknownRes },
    {
      jsonrpc: '2.0',
      id: 6,
      error: { code: -32_601, message: 'method not found: resources/list' },
    },
  )
})

test('createMcpRequestHandler handles tools/call validation, success, default error, and custom formatToolError', async () => {
  const calls: Array<{
    name: string
    args: Record<string, unknown>
    context: McpRequestContext | undefined
  }> = []

  const handler = createMcpRequestHandler(
    SERVER_INFO,
    SAMPLE_TOOLS,
    async (name, args, context) => {
      calls.push({ name, args, context })
      if (args['fail']) {
        throw new Error('boom')
      }
      return {
        content: [{ type: 'text', text: String(args['text'] ?? 'empty') }],
      }
    },
  )

  for (const params of [
    undefined,
    { name: 123 },
    { name: 'unknown' },
    { name: 'echo', arguments: ['bad'] },
  ]) {
    const badCall = await handler({
      jsonrpc: '2.0',
      id: 'bad',
      method: 'tools/call',
      params,
    })
    assert.deepEqual(
      { ...badCall },
      {
        jsonrpc: '2.0',
        id: 'bad',
        error: { code: -32_602, message: 'Invalid tool call parameters.' },
      },
    )
  }

  const controller = new AbortController()
  const context: McpRequestContext = { signal: controller.signal }

  const omittedArgsRes = await handler(
    {
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'echo' },
    },
    context,
  )
  assert.deepEqual(
    { ...omittedArgsRes },
    {
      jsonrpc: '2.0',
      id: 10,
      result: { content: [{ type: 'text', text: 'empty' }] },
    },
  )
  assert.deepEqual(calls[0], { name: 'echo', args: {}, context })

  const withArgsRes = await handler({
    jsonrpc: '2.0',
    id: 11,
    method: 'tools/call',
    params: { name: 'echo', arguments: { text: 'hello' } },
  })
  assert.deepEqual(
    { ...withArgsRes },
    {
      jsonrpc: '2.0',
      id: 11,
      result: { content: [{ type: 'text', text: 'hello' }] },
    },
  )

  const defaultErrorRes = await handler({
    jsonrpc: '2.0',
    id: 12,
    method: 'tools/call',
    params: { name: 'echo', arguments: { fail: true } },
  })
  assert.deepEqual(
    { ...defaultErrorRes },
    {
      jsonrpc: '2.0',
      id: 12,
      result: {
        content: [{ type: 'text', text: 'boom' }],
        isError: true,
      },
    },
  )

  const customHandler = createMcpRequestHandler(
    SERVER_INFO,
    SAMPLE_TOOLS,
    () => {
      throw new Error('custom failure')
    },
    {
      formatToolError: error => ({
        content: [
          {
            type: 'text',
            text: `formatted: ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
        isError: true,
      }),
    },
  )

  const customErrorRes = await customHandler({
    jsonrpc: '2.0',
    id: 13,
    method: 'tools/call',
    params: { name: 'echo' },
  })
  assert.deepEqual(
    { ...customErrorRes },
    {
      jsonrpc: '2.0',
      id: 13,
      result: {
        content: [{ type: 'text', text: 'formatted: custom failure' }],
        isError: true,
      },
    },
  )
})
