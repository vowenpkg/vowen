import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import { SLACK_MCP_PROVIDER } from '../../../../../.vowen/scripts/mcp/auth/slack.mts'

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface NativeHookCall {
  cwd: string
  input: Readonly<Record<string, unknown>>
  server: unknown
  serverName: string
  timeoutMs: number
  signal?: AbortSignal | undefined
  toolName: string
}

interface NativeReadMockState {
  whichResult: string | string[] | null
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{
    code: number | null
    signal: null
    stdout: string
    stderr: string
  }>
  hookCalls: NativeHookCall[]
  hookHandler: (config: NativeHookCall) => Promise<{
    outcome:
      | 'completed'
      | 'unavailable'
      | 'timed-out'
      | 'cancelled'
      | 'output-limit'
      | 'failed'
    value?: string | undefined
    problem?: string | undefined
    receipt?:
      | {
          durationApiMs: 0
          numTurns: 0
          totalCostUsd: 0
        }
      | undefined
  }>
  slackProvider: {
    serverName: string
    url: string
    clients: {
      claude: {
        kind: string
        clientId?: string | undefined
        callbackPort?: number | undefined
      }
    }
  }
}

const MOCK_KEY = Symbol.for('vowen.test.slackNativeReadMocks')

function defaultSlackProvider(): NativeReadMockState['slackProvider'] {
  return {
    serverName: SLACK_MCP_PROVIDER.serverName,
    url: SLACK_MCP_PROVIDER.url,
    clients: {
      claude: { ...SLACK_MCP_PROVIDER.clients.claude },
    },
  }
}

const mockState: NativeReadMockState = {
  whichResult: '/usr/local/bin/codex',
  spawnCalls: [],
  spawnHandler: async () => ({
    code: 0,
    signal: null,
    stdout: '[]',
    stderr: '',
  }),
  hookCalls: [],
  hookHandler: async () => ({
    outcome: 'completed',
    value: JSON.stringify({ results: 'ok' }),
  }),
  slackProvider: defaultSlackProvider(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:slack-native-read-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.slackNativeReadMocks')]
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:slack-native-read-which') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.slackNativeReadMocks')]
          export function whichSync() {
            return state.whichResult
          }
        `,
      }
    }
    if (url === 'mock:slack-native-read-hook') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.slackNativeReadMocks')]
          export function runClaudeNativeHook(config) {
            state.hookCalls.push(config)
            return state.hookHandler(config)
          }
        `,
      }
    }
    if (url === 'mock:slack-native-read-providers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.slackNativeReadMocks')]
          export const MCP_PROVIDERS = {
            get slack() {
              return state.slackProvider
            },
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/mcp/slack/native-read.mts')
    ) {
      if (specifier === '../../process/child-process.mts') {
        return {
          shortCircuit: true,
          url: 'mock:slack-native-read-child-process',
        }
      }
      if (specifier === '../../exe/path/which.mts') {
        return {
          shortCircuit: true,
          url: 'mock:slack-native-read-which',
        }
      }
      if (specifier === '../claude/hook.mts') {
        return {
          shortCircuit: true,
          url: 'mock:slack-native-read-hook',
        }
      }
      if (specifier === '../providers.mts') {
        return {
          shortCircuit: true,
          url: 'mock:slack-native-read-providers',
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  SLACK_HOSTED_CHANNEL_TOOL,
  SLACK_HOSTED_PUBLIC_SEARCH_TOOL,
  SLACK_HOSTED_THREAD_TOOL,
  createSlackHostedServer,
  inspectSlackHostedReadValue,
  readSlackHostedTool,
  slackHostedReadWindow,
  verifySlackHostedPublicRead,
} = await import('../../../../../.vowen/scripts/mcp/slack/native-read.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.whichResult = '/usr/local/bin/codex'
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stdout: '[]',
    stderr: '',
  })
  mockState.hookCalls.length = 0
  mockState.hookHandler = async () => ({
    outcome: 'completed',
    value: JSON.stringify({ results: 'ok' }),
  })
  mockState.slackProvider = defaultSlackProvider()
}

test('createSlackHostedServer handles OAuth metadata variants', t => {
  t.after(resetMocks)

  const server = createSlackHostedServer()
  assert.deepEqual(server, {
    kind: 'http',
    oauth: {
      callbackPort: SLACK_MCP_PROVIDER.clients.claude.callbackPort,
      clientId: SLACK_MCP_PROVIDER.clients.claude.clientId,
    },
    url: SLACK_MCP_PROVIDER.url,
  })

  mockState.slackProvider = {
    serverName: 'feet-slack',
    url: 'https://mcp.slack.com/mcp',
    clients: {
      claude: { kind: 'oauth' },
    },
  }
  assert.deepEqual(createSlackHostedServer(), {
    kind: 'http',
    oauth: {},
    url: 'https://mcp.slack.com/mcp',
  })

  mockState.slackProvider = {
    serverName: 'feet-slack',
    url: 'https://mcp.slack.com/mcp',
    clients: {
      claude: { kind: 'registration-unavailable' },
    },
  }
  assert.throws(
    () => createSlackHostedServer(),
    /Slack native read is unavailable/,
  )
})

test('readSlackHostedTool rejects aborted signal and non-claude clients', async t => {
  t.after(resetMocks)

  const controller = new AbortController()
  controller.abort(new Error('aborted'))
  await assert.rejects(
    () =>
      readSlackHostedTool(
        'read_channel',
        { channel: 'C123' },
        {
          client: 'claude',
          signal: controller.signal,
        },
      ),
    /aborted/,
  )

  const missingClient = await readSlackHostedTool('read_channel', {
    channel: 'C123',
  })
  assert.equal(missingClient.isError, true)
  assert.equal(missingClient.routeFailure, 'not-invocable-from-local-mcp')
  assert.match(missingClient.text, /Saw: unknown;/)

  const opencodeClient = await readSlackHostedTool(
    'read_channel',
    { channel: 'C123' },
    { client: 'opencode' },
  )
  assert.equal(opencodeClient.isError, true)
  assert.equal(opencodeClient.routeFailure, 'not-invocable-from-local-mcp')
  assert.match(opencodeClient.text, /Saw: opencode;/)
})

test('readSlackHostedTool inspects Codex hosted Slack connection states', async t => {
  t.after(resetMocks)

  mockState.whichResult = null
  const unavailable = await readSlackHostedTool(
    'read_channel',
    { channel: 'C123' },
    { client: 'codex' },
  )
  assert.equal(unavailable.isError, true)
  assert.equal(unavailable.routeFailure, 'connection-unavailable')
  assert.match(unavailable.text, /Saw: client-unavailable;/)
  assert.equal(mockState.spawnCalls.length, 0)

  mockState.whichResult = '/usr/local/bin/codex'
  mockState.spawnHandler = async () => ({
    code: 1,
    signal: null,
    stdout: '',
    stderr: 'boom',
  })
  const nonZero = await readSlackHostedTool(
    'read_channel',
    { channel: 'C123' },
    { client: 'codex' },
  )
  assert.equal(nonZero.routeFailure, 'connection-unavailable')
  assert.match(nonZero.text, /Saw: failed;/)
  assert.equal(mockState.spawnCalls[0]?.command, '/usr/local/bin/codex')
  assert.deepEqual(mockState.spawnCalls[0]?.args, ['mcp', 'list', '--json'])

  mockState.spawnHandler = async () => ({
    code: null,
    signal: null,
    stdout: '',
    stderr: '',
  })
  const nullCode = await readSlackHostedTool(
    'read_channel',
    { channel: 'C123' },
    { client: 'codex' },
  )
  assert.equal(nullCode.routeFailure, 'connection-unavailable')
  assert.match(nullCode.text, /Saw: failed;/)

  mockState.spawnHandler = async () => {
    const error = new Error('timed out') as Error & { code?: string }
    error.code = 'ETIMEDOUT'
    throw error
  }
  const timedOut = await readSlackHostedTool(
    'read_channel',
    { channel: 'C123' },
    { client: 'codex' },
  )
  assert.equal(timedOut.routeFailure, 'connection-unavailable')
  assert.match(timedOut.text, /Saw: timed-out;/)

  mockState.spawnHandler = async () => {
    throw 'non-object-failure'
  }
  const thrownPrimitive = await readSlackHostedTool(
    'read_channel',
    { channel: 'C123' },
    { client: 'codex' },
  )
  assert.equal(thrownPrimitive.routeFailure, 'connection-unavailable')
  assert.match(thrownPrimitive.text, /Saw: failed;/)

  const abortDuringSpawn = new AbortController()
  mockState.spawnHandler = async () => {
    abortDuringSpawn.abort(new Error('mid-spawn abort'))
    throw new Error('spawn failed')
  }
  await assert.rejects(
    () =>
      readSlackHostedTool(
        'read_channel',
        { channel: 'C123' },
        { client: 'codex', signal: abortDuringSpawn.signal },
      ),
    /mid-spawn abort/,
  )

  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stdout: JSON.stringify([
      { name: 'feet-slack', auth_status: 'not_logged_in' },
    ]),
    stderr: '',
  })
  const authRequired = await readSlackHostedTool(
    'read_channel',
    { channel: 'C123' },
    { client: 'codex' },
  )
  assert.equal(authRequired.isError, true)
  assert.equal(authRequired.routeFailure, 'authentication-required')
  assert.match(authRequired.text, /Saw: authentication-required;/)

  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stdout: JSON.stringify([{ name: 'feet-slack', auth_status: 'o_auth' }]),
    stderr: '',
  })
  const configured = await readSlackHostedTool(
    'read_channel',
    { channel: 'C123' },
    { client: 'codex' },
  )
  assert.equal(configured.isError, true)
  assert.equal('routeFailure' in configured, false)
  assert.match(configured.text, /cannot call a sibling Codex MCP tool/)
  assert.match(configured.text, /Saw: credential-present;/)
})

test('readSlackHostedTool validates tool names and invocation arguments', async t => {
  t.after(resetMocks)

  const unsupported = await readSlackHostedTool(
    'search_messages',
    { query: 'hello' },
    { client: 'claude' },
  )
  assert.equal(unsupported.isError, true)
  assert.match(unsupported.text, /Where: search_messages\./)

  const badThread = await readSlackHostedTool(
    'read_thread',
    { url: 'not-a-channel' },
    { client: 'claude' },
  )
  assert.equal(badThread.isError, true)
  assert.match(badThread.text, /hosted Slack thread input is invalid/)

  const badChannel = await readSlackHostedTool(
    'read_channel',
    { channel: 'invalid', limit: 10 },
    { client: 'claude' },
  )
  assert.equal(badChannel.isError, true)
  assert.match(badChannel.text, /hosted Slack channel input is invalid/)

  const badLimit = await readSlackHostedTool(
    'read_channel',
    { channel: 'C123456', limit: 101 },
    { client: 'claude' },
  )
  assert.equal(badLimit.isError, true)
  assert.match(badLimit.text, /hosted Slack channel input is invalid/)
  assert.equal(mockState.hookCalls.length, 0)
})

test('readSlackHostedTool handles OAuth registration errors and native hook failures', async t => {
  t.after(resetMocks)

  mockState.slackProvider = {
    serverName: 'feet-slack',
    url: 'https://mcp.slack.com/mcp',
    clients: {
      claude: { kind: 'registration-unavailable' },
    },
  }
  const noRegistration = await readSlackHostedTool(
    'read_channel',
    { channel: 'C123456' },
    { client: 'claude' },
  )
  assert.equal(noRegistration.isError, true)
  assert.equal(noRegistration.routeFailure, 'registration-unavailable')
  assert.match(noRegistration.text, /Where: OAuth registration\./)

  mockState.slackProvider = defaultSlackProvider()

  const hookFailureCases = [
    {
      result: { outcome: 'cancelled' as const },
      expectedRouteFailure: undefined,
      expectedText: /Saw: cancelled;.*inspect the native MCP error/,
    },
    {
      result: { outcome: 'timed-out' as const },
      expectedRouteFailure: 'connection-unavailable' as const,
      expectedText: /Saw: timed-out;.*restore the hosted Slack connection/,
    },
    {
      result: { outcome: 'unavailable' as const },
      expectedRouteFailure: 'connection-unavailable' as const,
      expectedText: /Saw: unavailable;.*restore the hosted Slack connection/,
    },
    {
      result: { outcome: 'output-limit' as const },
      expectedRouteFailure: undefined,
      expectedText: /Saw: output-limit;.*inspect the native MCP error/,
    },
    {
      result: { outcome: 'completed' as const },
      expectedRouteFailure: undefined,
      expectedText: /Saw: completed;.*inspect the native MCP error/,
    },
    {
      result: { outcome: 'failed' as const },
      expectedRouteFailure: undefined,
      expectedText: /Saw: failed;.*inspect the native MCP error/,
    },
    {
      result: {
        outcome: 'failed' as const,
        problem: 'OAuth authorization required for workspace',
      },
      expectedRouteFailure: 'authentication-required' as const,
      expectedText:
        /Saw: failed \(OAuth authorization required for workspace\);/,
    },
    {
      result: {
        outcome: 'failed' as const,
        problem: 'Transport unavailable: ECONNREFUSED',
      },
      expectedRouteFailure: 'connection-unavailable' as const,
      expectedText: /Saw: failed \(Transport unavailable: ECONNREFUSED\);/,
    },
    {
      result: {
        outcome: 'failed' as const,
        problem: 'unexpected failure',
      },
      expectedRouteFailure: undefined,
      expectedText:
        /Saw: failed \(unexpected failure\);.*inspect the native MCP error/,
    },
  ]

  for (const scenario of hookFailureCases) {
    mockState.hookHandler = async () => scenario.result
    const response = await readSlackHostedTool(
      'read_channel',
      { channel: 'C123456' },
      { client: 'claude' },
    )
    assert.equal(response.isError, true)
    assert.equal(response.routeFailure, scenario.expectedRouteFailure)
    assert.match(response.text, scenario.expectedText)
  }
})

test('readSlackHostedTool formats valid channel/thread reads and handles tool output errors', async t => {
  t.after(resetMocks)

  mockState.hookHandler = async () => ({
    outcome: 'completed',
    value: JSON.stringify({
      messages: 'msg 1\n',
      pagination_info: 'next=cursor',
    }),
  })
  const threadOk = await readSlackHostedTool(
    'read_thread',
    { url: 'C123456', ts: '1700000000.000100' },
    { client: 'claude' },
  )
  assert.deepEqual(threadOk, { text: 'msg 1\nnext=cursor' })
  assert.equal(mockState.hookCalls[0]?.toolName, SLACK_HOSTED_THREAD_TOOL)
  assert.deepEqual(mockState.hookCalls[0]?.input, {
    channel_id: 'C123456',
    message_ts: '1700000000.000100',
  })

  mockState.hookHandler = async () => ({
    outcome: 'completed',
    value: JSON.stringify({
      messages: 'msg 2',
      pagination_info: 'end',
    }),
  })
  const channelOk = await readSlackHostedTool(
    'read_channel',
    { channel: 'C999999', limit: 25 },
    { client: 'claude' },
  )
  assert.deepEqual(channelOk, { text: 'msg 2\nend' })
  assert.equal(mockState.hookCalls[1]?.toolName, SLACK_HOSTED_CHANNEL_TOOL)
  assert.deepEqual(mockState.hookCalls[1]?.input, {
    channel_id: 'C999999',
    limit: 25,
  })

  mockState.hookHandler = async () => ({
    outcome: 'completed',
    value: 'x'.repeat(1024 * 1024 + 1),
  })
  const tooLarge = await readSlackHostedTool(
    'read_channel',
    { channel: 'C123456' },
    { client: 'claude' },
  )
  assert.equal(tooLarge.isError, true)
  assert.match(tooLarge.text, /hosted Slack output is too large/)

  mockState.hookHandler = async () => ({
    outcome: 'completed',
    value: '{not-json',
  })
  const invalidJson = await readSlackHostedTool(
    'read_channel',
    { channel: 'C123456' },
    { client: 'claude' },
  )
  assert.equal(invalidJson.isError, true)
  assert.match(invalidJson.text, /malformed output/)

  mockState.hookHandler = async () => ({
    outcome: 'completed',
    value: JSON.stringify({ isError: true, error: 'not_logged_in' }),
  })
  const authToolError = await readSlackHostedTool(
    'read_channel',
    { channel: 'C123456' },
    { client: 'claude' },
  )
  assert.equal(authToolError.isError, true)
  assert.equal(authToolError.routeFailure, 'authentication-required')
  assert.match(authToolError.text, /Saw: not_logged_in;/)

  mockState.hookHandler = async () => ({
    outcome: 'completed',
    value: JSON.stringify({ ok: false, message: 'ECONNRESET by peer' }),
  })
  const connToolError = await readSlackHostedTool(
    'read_channel',
    { channel: 'C123456' },
    { client: 'claude' },
  )
  assert.equal(connToolError.isError, true)
  assert.equal(connToolError.routeFailure, 'connection-unavailable')
  assert.match(connToolError.text, /Saw: tool error;/)

  mockState.hookHandler = async () => ({
    outcome: 'completed',
    value: JSON.stringify({ status: 'failed' }),
  })
  const statusToolError = await readSlackHostedTool(
    'read_channel',
    { channel: 'C123456' },
    { client: 'claude' },
  )
  assert.equal(statusToolError.isError, true)
  assert.equal('routeFailure' in statusToolError, false)
  assert.match(statusToolError.text, /Saw: failed;/)

  mockState.hookHandler = async () => ({
    outcome: 'completed',
    value: JSON.stringify({ outcome: 'error' }),
  })
  const outcomeToolError = await readSlackHostedTool(
    'read_channel',
    { channel: 'C123456' },
    { client: 'claude' },
  )
  assert.equal(outcomeToolError.isError, true)
  assert.match(outcomeToolError.text, /Saw: error;/)

  mockState.hookHandler = async () => ({
    outcome: 'completed',
    value: JSON.stringify({ messages: 123, pagination_info: 'end' }),
  })
  const unsupportedShape = await readSlackHostedTool(
    'read_channel',
    { channel: 'C123456' },
    { client: 'claude' },
  )
  assert.equal(unsupportedShape.isError, true)
  assert.match(unsupportedShape.text, /error or unsupported response/)
})

test('slackHostedReadWindow validates clocks and computes UTC day bounds', () => {
  const defaultWindow = slackHostedReadWindow()
  assert.match(defaultWindow.after, /^\d{4}-\d{2}-\d{2}$/)
  assert.match(defaultWindow.before, /^\d{4}-\d{2}-\d{2}$/)

  const fixed = slackHostedReadWindow({
    now: Date.UTC(2026, 5, 15, 12, 0, 0),
  })
  assert.deepEqual(fixed, { after: '2026-06-14', before: '2026-06-16' })

  assert.throws(() => slackHostedReadWindow({ now: Number.NaN }), TypeError)
  assert.throws(
    () => slackHostedReadWindow({ now: Number.POSITIVE_INFINITY }),
    TypeError,
  )
})

test('inspectSlackHostedReadValue classifies shapes, protocol fields, and errors', () => {
  const oversized = inspectSlackHostedReadValue('a'.repeat(1024 * 1024 + 1))
  assert.deepEqual(oversized, {
    reason: 'oversized-output',
    shape: { byteCount: 1024 * 1024 + 1, kind: 'text' },
    state: 'failed',
  })

  assert.deepEqual(inspectSlackHostedReadValue('plain text'), {
    reason: 'text-output',
    shape: { byteCount: 10, kind: 'text' },
    state: 'unverified',
  })

  assert.deepEqual(inspectSlackHostedReadValue('[1, 2, 3]'), {
    reason: 'unknown-shape',
    shape: { kind: 'array', itemCount: 3 },
    state: 'unverified',
  })

  assert.deepEqual(inspectSlackHostedReadValue('42'), {
    reason: 'unknown-shape',
    shape: { kind: 'primitive' },
    state: 'unverified',
  })

  assert.deepEqual(
    inspectSlackHostedReadValue(
      JSON.stringify({ custom: 1, error: null, results: 'found' }),
    ),
    {
      reason: 'slack-results',
      shape: {
        fieldCount: 3,
        kind: 'object',
        protocolFields: [{ path: 'results', type: 'string' }],
      },
      state: 'verified',
    },
  )

  assert.deepEqual(
    inspectSlackHostedReadValue(JSON.stringify({ customOnly: true })),
    {
      reason: 'unknown-shape',
      shape: { fieldCount: 1, kind: 'object' },
      state: 'unverified',
    },
  )

  const richShape = inspectSlackHostedReadValue(
    JSON.stringify({
      ok: true,
      messages: [1, 2],
      total: 2,
      cursor: null,
      has_more: false,
      data: {
        ok: true,
        data: {
          ok: true,
        },
      },
    }),
  )
  assert.equal(richShape.state, 'unverified')
  assert.equal(richShape.reason, 'unknown-shape')
  assert.deepEqual(richShape.shape, {
    fieldCount: 6,
    kind: 'object',
    protocolFields: [
      { path: 'ok', type: 'boolean' },
      { path: 'messages', type: 'array', itemCount: 2 },
      { path: 'total', type: 'number' },
      { path: 'cursor', type: 'null' },
      { path: 'has_more', type: 'boolean' },
      { path: 'data', type: 'object' },
      { path: 'data.ok', type: 'boolean' },
      { path: 'data.data', type: 'object' },
    ],
  })

  // Exceed MAX_PROTOCOL_FIELDS (24) across depth 0 and depth 1.
  const nestedChild = {
    ok: true,
    messages: [],
    matches: [],
    results: '',
    total: 1,
    count: 1,
    cursor: 'c',
    has_more: false,
  }
  const manyFields = inspectSlackHostedReadValue(
    JSON.stringify({
      messages: nestedChild,
      matches: nestedChild,
      results: nestedChild,
      data: nestedChild,
    }),
  )
  assert.equal(manyFields.shape?.protocolFields?.length, 24)

  for (const payload of [
    { isError: true },
    { ok: false },
    { success: false },
    { status: 'ERROR' },
    { outcome: 'failed' },
    { error: 'boom' },
  ]) {
    const inspected = inspectSlackHostedReadValue(JSON.stringify(payload))
    assert.equal(inspected.state, 'failed')
    assert.equal(inspected.reason, 'tool-error')
  }
})

test('verifySlackHostedPublicRead reports native failure, verified, and receipt outcomes', async t => {
  t.after(resetMocks)

  mockState.hookHandler = async () => ({
    outcome: 'timed-out',
  })
  const failed = await verifySlackHostedPublicRead('/tmp/repo', 5000)
  assert.equal(failed.state, 'failed')
  assert.equal(failed.reason, 'native-call-failed')
  assert.equal(failed.nativeOutcome, 'timed-out')
  assert.equal(failed.server, 'feet-slack')
  assert.equal(failed.tool, SLACK_HOSTED_PUBLIC_SEARCH_TOOL)

  mockState.hookHandler = async () => ({
    outcome: 'completed',
  })
  const missingValue = await verifySlackHostedPublicRead('/tmp/repo', 5000, {
    now: Date.UTC(2026, 5, 15, 12, 0, 0),
  })
  assert.equal(missingValue.state, 'failed')
  assert.equal(missingValue.reason, 'native-call-failed')

  mockState.hookHandler = async () => ({
    outcome: 'completed',
    value: JSON.stringify({ results: 'message match' }),
    receipt: { durationApiMs: 0, numTurns: 0, totalCostUsd: 0 },
  })
  const verifiedWithReceipt = await verifySlackHostedPublicRead(
    '/tmp/repo',
    5000,
    {
      now: Date.UTC(2026, 5, 15, 12, 0, 0),
    },
  )
  assert.equal(verifiedWithReceipt.state, 'verified')
  assert.equal(verifiedWithReceipt.reason, 'slack-results')
  assert.deepEqual(verifiedWithReceipt.window, {
    after: '2026-06-14',
    before: '2026-06-16',
  })
  assert.deepEqual(verifiedWithReceipt.receipt, {
    durationApiMs: 0,
    numTurns: 0,
    totalCostUsd: 0,
  })
  assert.deepEqual(mockState.hookCalls[2]?.input, {
    content_types: 'messages',
    limit: 1,
    query: 'from:me after:2026-06-14 before:2026-06-16',
  })

  mockState.hookHandler = async () => ({
    outcome: 'completed',
    value: 'unstructured text',
  })
  const unverifiedWithoutReceipt = await verifySlackHostedPublicRead(
    '/tmp/repo',
    5000,
  )
  assert.equal(unverifiedWithoutReceipt.state, 'unverified')
  assert.equal(unverifiedWithoutReceipt.reason, 'text-output')
  assert.equal('receipt' in unverifiedWithoutReceipt, false)
})
