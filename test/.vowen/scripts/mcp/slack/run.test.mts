import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { SlackApiError } from '../../../../../.vowen/scripts/mcp/slack/errors.mts'

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const RUN_PATH = path.join(SCRIPTS_DIR, 'mcp/slack/run.mts')
const RUN_URL = pathToFileURL(RUN_PATH).href
const MOCK_KEY = Symbol.for('vowen.test.mcpSlackRunMocks')

interface MockCall {
  args: unknown[]
  method: string
}

interface MockState {
  calls: MockCall[]
  hostedHandler: (
    name: string,
    args: Record<string, unknown>,
    options: unknown,
  ) => Promise<{ isError?: boolean | undefined; text: string }>
  loggerInfos: string[]
  postMessageHandler: (
    token: string,
    channel: string,
    text: string,
    options?: unknown,
  ) => Promise<Record<string, unknown>>
  readChannelHandler: (
    token: string,
    channel: string,
    limit: number,
    options?: unknown,
  ) => Promise<Array<{ text?: string; ts?: string; user?: string }>>
  readThreadHandler: (
    token: string,
    channel: string,
    ts: string,
    options?: unknown,
  ) => Promise<Array<{ text?: string; ts?: string; user?: string }>>
  readTokenHandler: () => Promise<string | undefined>
  resolveUserNamesHandler: (
    token: string,
    ids: readonly string[],
    options?: unknown,
  ) => Promise<Map<string, string>>
  scriptArgs: string[]
  searchMessagesHandler: (
    token: string,
    query: string,
    count: number,
    options?: unknown,
  ) => Promise<Record<string, unknown>>
  serveCalls: Array<{ handle: unknown; input: unknown; write: unknown }>
}

const mockState: MockState = {
  calls: [],
  hostedHandler: async () => ({ text: 'hosted-ok' }),
  loggerInfos: [],
  postMessageHandler: async () => ({ ok: true }),
  readChannelHandler: async () => [],
  readThreadHandler: async () => [],
  readTokenHandler: async () => 'xoxp-default',
  resolveUserNamesHandler: async () => new Map(),
  scriptArgs: [],
  searchMessagesHandler: async () => ({ messages: { matches: [] }, ok: true }),
  serveCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

function resetMockState(): void {
  mockState.calls = []
  mockState.hostedHandler = async () => ({ text: 'hosted-ok' })
  mockState.loggerInfos = []
  mockState.postMessageHandler = async () => ({ ok: true })
  mockState.readChannelHandler = async () => []
  mockState.readThreadHandler = async () => []
  mockState.readTokenHandler = async () => 'xoxp-default'
  mockState.resolveUserNamesHandler = async () => new Map()
  mockState.scriptArgs = []
  mockState.searchMessagesHandler = async () => ({
    messages: { matches: [] },
    ok: true,
  })
  mockState.serveCalls = []
}

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:slack-run-client') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpSlackRunMocks')]
          export async function readThread(token, channel, ts, options) {
            state.calls.push({ method: 'readThread', args: [token, channel, ts, options] })
            return await state.readThreadHandler(token, channel, ts, options)
          }
          export async function readChannel(token, channel, limit, options) {
            state.calls.push({ method: 'readChannel', args: [token, channel, limit, options] })
            return await state.readChannelHandler(token, channel, limit, options)
          }
          export async function searchMessages(token, query, count, options) {
            state.calls.push({ method: 'searchMessages', args: [token, query, count, options] })
            return await state.searchMessagesHandler(token, query, count, options)
          }
          export async function resolveUserNames(token, ids, options) {
            state.calls.push({ method: 'resolveUserNames', args: [token, ids, options] })
            return await state.resolveUserNamesHandler(token, ids, options)
          }
          export async function postMessage(token, channel, text, options) {
            state.calls.push({ method: 'postMessage', args: [token, channel, text, options] })
            return await state.postMessageHandler(token, channel, text, options)
          }
        `,
      }
    }
    if (url === 'mock:slack-run-credential') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpSlackRunMocks')]
          export function missingTokenMessage() {
            return 'Missing Slack user token.'
          }
          export async function readSlackUserToken() {
            state.calls.push({ method: 'readSlackUserToken', args: [] })
            return await state.readTokenHandler()
          }
        `,
      }
    }
    if (url === 'mock:slack-run-native-read') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpSlackRunMocks')]
          export async function readSlackHostedTool(name, args, options) {
            state.calls.push({ method: 'readSlackHostedTool', args: [name, args, options] })
            return await state.hostedHandler(name, args, options)
          }
        `,
      }
    }
    if (url === 'mock:slack-run-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpSlackRunMocks')]
          export function getScriptArgs() {
            return [...state.scriptArgs]
          }
          export function getScriptLogger() {
            return {
              info(message) {
                state.loggerInfos.push(message)
              },
              log() {},
              warn() {},
              error() {},
              fail() {},
            }
          }
        `,
      }
    }
    if (url === 'mock:slack-run-stdio') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpSlackRunMocks')]
          export function writeMcpStdioResponse() {}
          export async function serveMcpStdio(input, handle, write) {
            state.serveCalls.push({ input, handle, write })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL) {
      if (specifier === './client.mts') {
        return { shortCircuit: true, url: 'mock:slack-run-client' }
      }
      if (specifier === './credential.mts') {
        return { shortCircuit: true, url: 'mock:slack-run-credential' }
      }
      if (specifier === './native-read.mts') {
        return { shortCircuit: true, url: 'mock:slack-run-native-read' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:slack-run-script-output' }
      }
      if (specifier === '../stdio.mts') {
        return { shortCircuit: true, url: 'mock:slack-run-stdio' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  SCRIPT_META,
  SLACK_CONFIRMATION_TTL_MS,
  SLACK_MAX_CONFIRMATIONS,
  SLACK_MAX_PENDING_REQUESTS,
  handleRequest,
  handleToolCall,
  main,
  previewText,
} = await import('../../../../../.vowen/scripts/mcp/slack/run.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

const BYPASS_PHRASE = 'Allow connector-write bypass'

const CLIENT_ENV_KEYS = [
  'VOWEN_MCP_CLIENT',
  'CODEX_THREAD_ID',
  'CODEX_INTERNAL_ORIGINATOR',
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'OPENCODE_CONFIG',
  'OPENCODE_CONFIG_CONTENT',
  'OPENCODE_CONFIG_DIR',
] as const

function clearClientEnv(t: test.TestContext): void {
  const saved = new Map<string, string | undefined>()
  for (const key of CLIENT_ENV_KEYS) {
    saved.set(key, process.env[key])
    delete process.env[key]
  }
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })
}

function extractPreviewToken(preview: string): string {
  const match = /confirm_token: (send-[0-9a-f]+)/u.exec(preview)
  assert.ok(match?.[1], `Expected confirm_token in preview:\n${preview}`)
  return match[1]
}

test('previewText formats channel, optional threadTs, text, and confirm token', () => {
  const rootPreview = previewText('C123', 'hello world', 'send-abc')
  assert.match(rootPreview, /Channel: C123/)
  assert.doesNotMatch(rootPreview, /Thread:/)
  assert.match(rootPreview, /hello world/)
  assert.match(rootPreview, /confirm_token: send-abc/)

  const replyPreview = previewText('C123', 'reply text', 'send-def', {
    threadTs: '1700000000.000100',
  })
  assert.match(replyPreview, /Channel: C123\n  Thread:  1700000000\.000100/)
  assert.match(replyPreview, /reply text/)
  assert.match(replyPreview, /confirm_token: send-def/)
})

test('handleToolCall enforces abort signals, bypass phrase, and argument validation before credential lookup', async () => {
  resetMockState()

  const preAborted = new AbortController()
  preAborted.abort(new Error('cancelled-before'))
  await assert.rejects(
    handleToolCall(
      'read_channel',
      { channel: 'C123' },
      {
        signal: preAborted.signal,
      },
    ),
    { message: 'cancelled-before' },
  )
  assert.equal(mockState.calls.length, 0)

  const writeRejected = await handleToolCall('post_message', {
    channel: 'C123',
    text: 'hello',
  })
  assert.equal(writeRejected.isError, true)
  assert.match(
    writeRejected.content[0]?.text ?? '',
    /Slack connector is read-only/,
  )
  assert.equal(mockState.calls.length, 0)

  const replyRejected = await handleToolCall('reply_to_thread', {
    authorization_phrase: 'wrong',
    text: 'hello',
    url: 'C123',
  })
  assert.equal(replyRejected.isError, true)
  assert.match(
    replyRejected.content[0]?.text ?? '',
    /Slack connector is read-only/,
  )
  assert.equal(mockState.calls.length, 0)

  const invalidArgs = await handleToolCall('read_channel', {
    channel: 'not-a-channel',
  })
  assert.equal(invalidArgs.isError, true)
  assert.equal(
    invalidArgs.content[0]?.text,
    'channel must be a Slack channel ID.',
  )
  assert.equal(mockState.calls.length, 0)

  const midAbort = new AbortController()
  mockState.readTokenHandler = async () => {
    midAbort.abort(new Error('cancelled-after-token'))
    return 'xoxp-token'
  }
  await assert.rejects(
    handleToolCall(
      'read_channel',
      { channel: 'C123' },
      {
        signal: midAbort.signal,
      },
    ),
    { message: 'cancelled-after-token' },
  )
})

test('handleToolCall routes missing-token calls to hosted read or missingTokenMessage', async t => {
  resetMockState()
  clearClientEnv(t)
  process.env['VOWEN_MCP_CLIENT'] = 'claude'
  mockState.readTokenHandler = async () => undefined

  const hostedChannel = await handleToolCall('read_channel', {
    channel: 'C123',
  })
  assert.deepEqual(hostedChannel, {
    content: [{ text: 'hosted-ok', type: 'text' }],
    isError: false,
  })
  const hostedCall = mockState.calls.find(
    call => call.method === 'readSlackHostedTool',
  )
  assert.ok(hostedCall)
  assert.equal(hostedCall.args[0], 'read_channel')
  assert.deepEqual(hostedCall.args[2], { client: 'claude', signal: undefined })

  mockState.hostedHandler = async () => ({ isError: true, text: 'hosted-err' })
  const hostedThread = await handleToolCall('read_thread', {
    ts: '1700000000.000100',
    url: 'C123',
  })
  assert.deepEqual(hostedThread, {
    content: [{ text: 'hosted-err', type: 'text' }],
    isError: true,
  })

  for (const [toolName, args] of [
    ['search_messages', { query: 'incident' }],
    ['resolve_users', { ids: ['U1'] }],
    [
      'post_message',
      { authorization_phrase: BYPASS_PHRASE, channel: 'C123', text: 'hi' },
    ],
  ] as const) {
    const res = await handleToolCall(toolName, { ...args })
    assert.deepEqual(res, {
      content: [{ text: 'Missing Slack user token.', type: 'text' }],
      isError: true,
    })
  }
})

test('handleToolCall reads threads and channels with a token', async () => {
  resetMockState()

  const badRef = await handleToolCall('read_thread', { url: 'invalid-ref' })
  assert.equal(badRef.isError, true)
  assert.match(
    badRef.content[0]?.text ?? '',
    /Could not read a channel and timestamp/,
  )

  mockState.readThreadHandler = async () => [
    { text: 'Hi <@U1> and <@U2>', ts: '1700000000.000100', user: 'U1' },
    { text: undefined, ts: undefined, user: undefined },
    { text: 'ping', ts: '1700000001.000200', user: 'U3' },
  ]
  mockState.resolveUserNamesHandler = async (_token, ids) => {
    assert.deepEqual([...ids], ['U1', 'U2', 'U3'])
    return new Map([['U1', 'Alice']])
  }
  const threadRes = await handleToolCall('read_thread', {
    url: 'https://team.slack.com/archives/C123/p1700000000000100',
  })
  assert.equal(threadRes.isError, false)
  assert.match(threadRes.content[0]?.text ?? '', /Alice/)
  assert.match(threadRes.content[0]?.text ?? '', /Hi @Alice and @U2/)
  assert.match(threadRes.content[0]?.text ?? '', /unknown/)
  assert.match(threadRes.content[0]?.text ?? '', /U3/)

  mockState.resolveUserNamesHandler = async () => new Map([['U1', 'Alice']])
  mockState.readChannelHandler = async (_token, channel, limit) => {
    assert.equal(channel, 'C123')
    assert.equal(limit, 50)
    return [{ text: 'channel msg', ts: '1700000002.000100', user: 'U1' }]
  }
  const channelDefaultRes = await handleToolCall('read_channel', {
    channel: 'C123',
  })
  assert.equal(channelDefaultRes.isError, false)
  assert.match(channelDefaultRes.content[0]?.text ?? '', /channel msg/)

  mockState.readChannelHandler = async (_token, channel, limit) => {
    assert.equal(channel, 'C123')
    assert.equal(limit, 10)
    return []
  }
  const channelCustomRes = await handleToolCall('read_channel', {
    channel: 'C123',
    limit: 10,
  })
  assert.equal(channelCustomRes.isError, false)
})

test('handleToolCall searches messages and resolves users with a token', async () => {
  resetMockState()

  mockState.searchMessagesHandler = async (_token, query, count) => ({
    count,
    ok: true,
    query,
  })
  const searchDefaultRes = await handleToolCall('search_messages', {
    query: 'in:#eng',
  })
  assert.deepEqual(JSON.parse(searchDefaultRes.content[0]?.text ?? '{}'), {
    count: 20,
    ok: true,
    query: 'in:#eng',
  })

  const searchCustomRes = await handleToolCall('search_messages', {
    count: 5,
    query: 'deploy',
  })
  assert.deepEqual(JSON.parse(searchCustomRes.content[0]?.text ?? '{}'), {
    count: 5,
    ok: true,
    query: 'deploy',
  })

  mockState.resolveUserNamesHandler = async () =>
    new Map([
      ['U1', 'Alice'],
      ['W2', 'Bob'],
    ])
  const usersRes = await handleToolCall('resolve_users', {
    ids: ['U1', 'W2'],
  })
  assert.equal(usersRes.isError, false)
  assert.deepEqual(JSON.parse(usersRes.content[0]?.text ?? '{}'), {
    U1: 'Alice',
    W2: 'Bob',
  })
})

test('handleToolCall previews, confirms, and rejects replays or mismatched write payloads', async () => {
  resetMockState()

  const postPreview = await handleToolCall('post_message', {
    authorization_phrase: BYPASS_PHRASE,
    channel: 'C123',
    confirm_token: '',
    text: 'deploy starting',
  })
  assert.equal(postPreview.isError, false)
  const postToken = extractPreviewToken(postPreview.content[0]?.text ?? '')

  const postSent = await handleToolCall('post_message', {
    authorization_phrase: BYPASS_PHRASE,
    channel: 'C123',
    confirm_token: postToken,
    text: 'deploy starting',
  })
  assert.deepEqual(postSent, {
    content: [{ text: 'Sent to C123.', type: 'text' }],
    isError: false,
  })
  const postCalls = mockState.calls.filter(c => c.method === 'postMessage')
  assert.equal(postCalls.length, 1)
  assert.equal(postCalls[0]?.args[1], 'C123')
  assert.equal(postCalls[0]?.args[2], 'deploy starting')

  const postReplay = await handleToolCall('post_message', {
    authorization_phrase: BYPASS_PHRASE,
    channel: 'C123',
    confirm_token: postToken,
    text: 'deploy starting',
  })
  assert.equal(postReplay.isError, true)
  assert.match(postReplay.content[0]?.text ?? '', /confirm_token is invalid/)

  const badReplyRef = await handleToolCall('reply_to_thread', {
    authorization_phrase: BYPASS_PHRASE,
    text: 'reply',
    url: 'invalid-ref',
  })
  assert.equal(badReplyRef.isError, true)
  assert.match(
    badReplyRef.content[0]?.text ?? '',
    /Could not read a channel and timestamp/,
  )

  const replyPreview = await handleToolCall('reply_to_thread', {
    authorization_phrase: BYPASS_PHRASE,
    text: 'reply text',
    ts: '1700000000.000100',
    url: 'C123',
  })
  const replyToken = extractPreviewToken(replyPreview.content[0]?.text ?? '')

  const mismatch = await handleToolCall('reply_to_thread', {
    authorization_phrase: BYPASS_PHRASE,
    confirm_token: replyToken,
    text: 'different text',
    ts: '1700000000.000100',
    url: 'C123',
  })
  assert.equal(mismatch.isError, true)

  const replyPreview2 = await handleToolCall('reply_to_thread', {
    authorization_phrase: BYPASS_PHRASE,
    text: 'reply text',
    ts: '1700000000.000100',
    url: 'C123',
  })
  const replyToken2 = extractPreviewToken(replyPreview2.content[0]?.text ?? '')
  const replySent = await handleToolCall('reply_to_thread', {
    authorization_phrase: BYPASS_PHRASE,
    confirm_token: replyToken2,
    text: 'reply text',
    ts: '1700000000.000100',
    url: 'C123',
  })
  assert.deepEqual(replySent, {
    content: [
      { text: 'Sent to C123 (thread 1700000000.000100).', type: 'text' },
    ],
    isError: false,
  })
})

test('handleToolCall expires, prunes, and evicts write confirmations past TTL or capacity', async t => {
  resetMockState()
  let now = 1_000_000
  t.mock.method(Date, 'now', () => now)

  const expiringPreview = await handleToolCall('post_message', {
    authorization_phrase: BYPASS_PHRASE,
    channel: 'C123',
    text: 'will expire',
  })
  const expiringToken = extractPreviewToken(
    expiringPreview.content[0]?.text ?? '',
  )
  const prunedPreview = await handleToolCall('post_message', {
    authorization_phrase: BYPASS_PHRASE,
    channel: 'C123',
    text: 'will be pruned',
  })
  const prunedToken = extractPreviewToken(prunedPreview.content[0]?.text ?? '')

  now += SLACK_CONFIRMATION_TTL_MS + 1
  const expiredUse = await handleToolCall('post_message', {
    authorization_phrase: BYPASS_PHRASE,
    channel: 'C123',
    confirm_token: expiringToken,
    text: 'will expire',
  })
  assert.equal(expiredUse.isError, true)

  const freshPreview = await handleToolCall('post_message', {
    authorization_phrase: BYPASS_PHRASE,
    channel: 'C123',
    text: 'fresh',
  })
  assert.ok(extractPreviewToken(freshPreview.content[0]?.text ?? ''))

  const afterPrune = await handleToolCall('post_message', {
    authorization_phrase: BYPASS_PHRASE,
    channel: 'C123',
    confirm_token: prunedToken,
    text: 'will be pruned',
  })
  assert.equal(afterPrune.isError, true)

  const issuedTokens: string[] = []
  for (let i = 0; i <= SLACK_MAX_CONFIRMATIONS; i += 1) {
    const res = await handleToolCall('post_message', {
      authorization_phrase: BYPASS_PHRASE,
      channel: 'C123',
      text: `msg-${i}`,
    })
    issuedTokens.push(extractPreviewToken(res.content[0]?.text ?? ''))
  }
  const evicted = await handleToolCall('post_message', {
    authorization_phrase: BYPASS_PHRASE,
    channel: 'C123',
    confirm_token: issuedTokens[0],
    text: 'msg-0',
  })
  assert.equal(evicted.isError, true)

  const latest = await handleToolCall('post_message', {
    authorization_phrase: BYPASS_PHRASE,
    channel: 'C123',
    confirm_token: issuedTokens[SLACK_MAX_CONFIRMATIONS],
    text: `msg-${SLACK_MAX_CONFIRMATIONS}`,
  })
  assert.equal(latest.isError, false)
})

test('handleRequest initializes clientInfo and formats SlackApiError and generic errors', async t => {
  resetMockState()
  clearClientEnv(t)

  const signal = new AbortController().signal
  const context = { signal }

  const initRes = await handleRequest(
    {
      id: 1,
      jsonrpc: '2.0',
      method: 'initialize',
      params: {
        capabilities: {},
        clientInfo: { name: 'Claude Code', version: '1.0' },
        protocolVersion: '2024-11-05',
      },
    },
    context,
  )
  assert.ok(initRes && 'result' in initRes)

  mockState.readTokenHandler = async () => undefined
  const hostedViaInit = await handleRequest(
    {
      id: 2,
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { arguments: { channel: 'C123' }, name: 'read_channel' },
    },
    context,
  )
  assert.ok(hostedViaInit && 'result' in hostedViaInit)
  const hostedCall = mockState.calls.find(
    c => c.method === 'readSlackHostedTool',
  )
  assert.deepEqual(hostedCall?.args[2], { client: 'claude', signal })

  mockState.readTokenHandler = async () => 'xoxp-token'
  mockState.readChannelHandler = async () => {
    throw new SlackApiError('ratelimited', 'slack conversations.history failed')
  }
  const apiErrorRes = await handleRequest({
    id: 3,
    jsonrpc: '2.0',
    method: 'tools/call',
    params: { arguments: { channel: 'C123' }, name: 'read_channel' },
  })
  assert.deepEqual(apiErrorRes?.['result'], {
    content: [{ text: 'slack conversations.history failed', type: 'text' }],
    isError: true,
  })

  mockState.readChannelHandler = async () => {
    throw new Error('socket hang up')
  }
  const genericErrorRes = await handleRequest({
    id: 4,
    jsonrpc: '2.0',
    method: 'tools/call',
    params: { arguments: { channel: 'C123' }, name: 'read_channel' },
  })
  assert.equal(
    (genericErrorRes?.['result'] as { isError?: boolean })?.isError,
    true,
  )
  assert.match(
    (genericErrorRes?.['result'] as { content: Array<{ text: string }> })
      ?.content[0]?.text ?? '',
    /Slack request failed/,
  )
})

test('handleRequest rejects aborted queue calls and enforces queue backpressure', async () => {
  resetMockState()

  const abortedController = new AbortController()
  abortedController.abort(new Error('queue-aborted'))
  const abortedRes = await handleRequest(
    {
      id: 5,
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { arguments: { channel: 'C123' }, name: 'read_channel' },
    },
    { signal: abortedController.signal },
  )
  assert.equal((abortedRes?.['result'] as { isError?: boolean })?.isError, true)

  let releaseBlocker: (() => void) | undefined
  const blocker = new Promise<void>(resolve => {
    releaseBlocker = resolve
  })
  mockState.readChannelHandler = async () => []
  mockState.readTokenHandler = async () => {
    await blocker
    return 'xoxp-token'
  }

  const inflight: Array<Promise<unknown>> = []
  for (let i = 0; i < SLACK_MAX_PENDING_REQUESTS + 1; i += 1) {
    inflight.push(
      handleRequest({
        id: 100 + i,
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { arguments: { channel: 'C123' }, name: 'read_channel' },
      }),
    )
    if (i === 0) {
      await Promise.resolve()
    }
  }

  const overflowRes = await handleRequest({
    id: 999,
    jsonrpc: '2.0',
    method: 'tools/call',
    params: { arguments: { channel: 'C123' }, name: 'read_channel' },
  })
  assert.deepEqual(overflowRes?.['result'], {
    content: [
      {
        text: 'Slack request queue is full. Fix: wait for pending calls to finish and retry.',
        type: 'text',
      },
    ],
    isError: true,
  })

  releaseBlocker?.()
  await Promise.all(inflight)
})

test('main validates args, logs readiness, serves stdio, and exposes SCRIPT_META', async () => {
  resetMockState()

  assert.equal(SCRIPT_META.json, 'native')
  assert.match(SCRIPT_META.describe, /Slack/)
  assert.match(SCRIPT_META.help ?? '', /--json/)

  mockState.scriptArgs = ['--unexpected']
  await assert.rejects(main(), {
    message: 'MCP server accepts only --json for its native JSON-RPC stream.',
  })
  assert.equal(mockState.serveCalls.length, 0)

  mockState.scriptArgs = []
  await main()
  assert.deepEqual(mockState.loggerInfos, ['[slack] ready (stdio)'])
  assert.equal(mockState.serveCalls.length, 1)
  assert.equal(mockState.serveCalls[0]?.input, process.stdin)
})

test('run.mts CLI entrypoint handles --describe, --help, --json ping, and invalid args', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'slack-run-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const spawnMtsUrl = pathToFileURL(path.join(SCRIPTS_DIR, 'ai/spawn.mts')).href
  const importHookPath = path.join(dir, 'resolve-spawn-hook.mjs')
  writeFileSync(
    importHookPath,
    `
      import { registerHooks } from 'node:module'
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (
            context.parentURL?.endsWith('/.vowen/scripts/mcp/claude/config.mts') &&
            specifier === '../../ai/spawn.mjs'
          ) {
            return { shortCircuit: true, url: ${JSON.stringify(spawnMtsUrl)} }
          }
          return nextResolve(specifier, context)
        },
      })
    `,
    'utf8',
  )

  const describeRun = spawnSync(
    process.execPath,
    ['--import', importHookPath, RUN_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'run.mts')
  assert.match(manifest.description, /Slack/)

  const helpRun = spawnSync(
    process.execPath,
    ['--import', importHookPath, RUN_PATH, '--help'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(
    helpRun.stdout,
    /Usage: node \.vowen\/scripts\/mcp\/slack\/run\.mts/,
  )

  const pingRun = spawnSync(
    process.execPath,
    ['--import', importHookPath, RUN_PATH, '--json'],
    {
      cwd: dir,
      encoding: 'utf8',
      input: `${JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'ping' })}\n`,
    },
  )
  assert.equal(pingRun.status, 0, pingRun.stderr)
  assert.deepEqual(JSON.parse(pingRun.stdout.trim()), {
    id: 1,
    jsonrpc: '2.0',
    result: {},
  })

  const badArgRun = spawnSync(
    process.execPath,
    ['--import', importHookPath, RUN_PATH, '--unexpected'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.notEqual(badArgRun.status, 0)
  assert.match(
    badArgRun.stderr,
    /MCP server accepts only --json for its native JSON-RPC stream\./,
  )
})
