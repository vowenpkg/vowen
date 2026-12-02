import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { Readable } from 'node:stream'
import test, { beforeEach, describe } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { CliSpawnResult } from '../../../../../.vowen/scripts/ai/bridge/util.mts'
import type { CredentialName } from '../../../../../.vowen/scripts/ai/provider/credentials.mts'

interface SpawnCall {
  readonly args: readonly string[]
  readonly command: string
  readonly options: {
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly timeoutMs?: number | undefined
  }
  readonly prompt: string
}

interface ClaudeMockState {
  credentialCalls: CredentialName[]
  credentialValue: string | undefined
  scriptStdoutChunks: string[]
  spawnCalls: SpawnCall[]
  spawnImpl:
    | ((
        command: string,
        args: readonly string[],
        prompt: string,
        options?: {
          readonly env?: NodeJS.ProcessEnv | undefined
          readonly timeoutMs?: number | undefined
        },
      ) => Promise<CliSpawnResult>)
    | undefined
  startServerImpl: ((server: Server, port: number) => Promise<void>) | undefined
  stopServerImpl: ((server: Server) => Promise<void>) | undefined
}

const MOCK_STATE_KEY = Symbol.for('vowen.bridge.claude.test.mocks')
const mockState: ClaudeMockState = {
  credentialCalls: [],
  credentialValue: undefined,
  scriptStdoutChunks: [],
  spawnCalls: [],
  spawnImpl: undefined,
  startServerImpl: undefined,
  stopServerImpl: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_STATE_KEY] = mockState

const UTIL_MOCK = 'vowen-mock://bridge-claude/util.mts'
const CREDENTIALS_MOCK = 'vowen-mock://bridge-claude/provider-credentials.mts'
const SCRIPT_OUTPUT_MOCK = 'vowen-mock://bridge-claude/script-output.mts'

const REAL_UTIL_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/ai/bridge/util.mts'),
).href
const REAL_CREDENTIALS_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/ai/provider/credentials.mts'),
).href
const REAL_SCRIPT_OUTPUT_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/process/script-output.mts'),
).href

registerHooks({
  load(url, context, nextLoad) {
    if (url === UTIL_MOCK) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
import * as real from ${JSON.stringify(REAL_UTIL_URL)}
const state = globalThis[Symbol.for('vowen.bridge.claude.test.mocks')]
export const {
  buildChatCompletionChunk,
  buildChatCompletionResponse,
  createLoopbackServer,
  extractEffort,
  extractModel,
  extractPromptFromMessages,
  extractStream,
  generateResponseId,
  handleHealthRequest,
  handleModelsRequest,
  parseOpenAIChatRequest,
  readJsonBody,
  respondError,
  respondJson,
  SSE_DONE,
  toSseFrame,
} = real
export async function spawnCli(command, args, prompt, options = {}) {
  state.spawnCalls.push({ command, args, prompt, options })
  if (state.spawnImpl) {
    return await state.spawnImpl(command, args, prompt, options)
  }
  return { ok: false, reason: 'unmocked spawnCli', status: 500 }
}
export async function startServer(server, port) {
  if (state.startServerImpl) {
    return await state.startServerImpl(server, port)
  }
  return await real.startServer(server, port)
}
export async function stopServer(server) {
  if (state.stopServerImpl) {
    return await state.stopServerImpl(server)
  }
  return await real.stopServer(server)
}
`,
      }
    }
    if (url === CREDENTIALS_MOCK) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
import * as real from ${JSON.stringify(REAL_CREDENTIALS_URL)}
const state = globalThis[Symbol.for('vowen.bridge.claude.test.mocks')]
export const { CLAUDE_KEYCHAIN_ACCOUNT, CLAUDE_KEYCHAIN_SERVICE } = real
export async function readCredential(name) {
  state.credentialCalls.push(name)
  return state.credentialValue
}
`,
      }
    }
    if (url === SCRIPT_OUTPUT_MOCK) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
import * as real from ${JSON.stringify(REAL_SCRIPT_OUTPUT_URL)}
const state = globalThis[Symbol.for('vowen.bridge.claude.test.mocks')]
export const { getScriptArgs, getScriptLogger, scriptStdio, writeScriptStderr } = real
export function writeScriptStdout(chunk) {
  state.scriptStdoutChunks.push(String(chunk))
  return true
}
`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/bridge/claude.mts')) {
      if (specifier === './util.mts') {
        return { shortCircuit: true, url: UTIL_MOCK }
      }
      if (specifier === '../provider/credentials.mts') {
        return { shortCircuit: true, url: CREDENTIALS_MOCK }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  buildClaudeArgs,
  buildClaudeSpawnEnv,
  CLAUDE_KEYCHAIN_ACCOUNT,
  CLAUDE_KEYCHAIN_SERVICE,
  CLAUDE_SHIM_MODEL_IDS,
  ClaudeCodeResultSchema,
  claudeCodeJsonToChatCompletion,
  createClaudeCodeShimServer,
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_CLAUDE_SHIM_PORT,
  extractOauthAccessToken,
  getClaudeHealth,
  handleClaudeCodeRequest,
  main,
  parseClaudeCodeJson,
  parseClaudeDoctorText,
  readClaudeOauthToken,
} = await import('../../../../../.vowen/scripts/ai/bridge/claude.mts')
const { ANTHROPIC_FAMILIES } =
  await import('../../../../../.vowen/scripts/ai/claude-model.mts')

interface RecordedResponse {
  body: string
  destroyed: boolean
  headers: Record<string, string>
  headersSent: boolean
  res: ServerResponse
  statusCode: number
  writableEnded: boolean
}

function createMockResponse(): RecordedResponse & { done: Promise<void> } {
  const chunks: Buffer[] = []
  let resolveDone: () => void = () => {}
  const done = new Promise<void>(resolve => {
    resolveDone = resolve
  })
  const state: RecordedResponse = {
    body: '',
    destroyed: false,
    headers: {},
    headersSent: false,
    res: undefined as unknown as ServerResponse,
    statusCode: 0,
    writableEnded: false,
  }
  const res = {
    get destroyed() {
      return state.destroyed
    },
    end(chunk?: Buffer | string) {
      if (chunk !== undefined) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      }
      state.body = Buffer.concat(chunks).toString('utf8')
      state.writableEnded = true
      resolveDone()
      return res
    },
    get headersSent() {
      return state.headersSent
    },
    get writableEnded() {
      return state.writableEnded
    },
    write(chunk: Buffer | string) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      return true
    },
    writeHead(status: number, headers?: Record<string, string>) {
      state.statusCode = status
      state.headersSent = true
      if (headers) {
        state.headers = { ...headers }
      }
      return res
    },
  } as unknown as ServerResponse
  state.res = res
  return Object.assign(state, { done })
}

async function dispatchServerRequest(
  server: Server,
  options: {
    body?: string | undefined
    method?: string | undefined
    url?: string | undefined
  },
): Promise<RecordedResponse> {
  const req = Readable.from(
    options.body !== undefined ? [Buffer.from(options.body)] : [],
  ) as unknown as IncomingMessage
  req.url = options.url
  req.method = options.method ?? 'GET'
  const mockRes = createMockResponse()
  server.emit('request', req, mockRes.res)
  await mockRes.done
  return mockRes
}

beforeEach(() => {
  mockState.credentialCalls = []
  mockState.credentialValue = undefined
  mockState.scriptStdoutChunks = []
  mockState.spawnCalls = []
  mockState.spawnImpl = undefined
  mockState.startServerImpl = undefined
  mockState.stopServerImpl = undefined
})

describe('claude bridge constants and credential helpers', () => {
  test('exports expected defaults, model IDs, keychain constants, and TypeBox schema', () => {
    assert.equal(DEFAULT_CLAUDE_SHIM_PORT, 8082)
    assert.equal(DEFAULT_CLAUDE_MODEL, 'sonnet')
    assert.deepEqual(CLAUDE_SHIM_MODEL_IDS, ANTHROPIC_FAMILIES.toReversed())
    assert.equal(CLAUDE_KEYCHAIN_ACCOUNT, 'claudeAiOauth')
    assert.equal(CLAUDE_KEYCHAIN_SERVICE, 'Claude Code-credentials')
    assert.equal(ClaudeCodeResultSchema.type, 'object')
  })

  test('extractOauthAccessToken handles bare tokens, valid envelopes, and malformed inputs', () => {
    assert.equal(
      extractOauthAccessToken('sk-ant-oat01-bare'),
      'sk-ant-oat01-bare',
    )
    assert.equal(extractOauthAccessToken('{not-json'), undefined)
    assert.equal(extractOauthAccessToken('{}'), undefined)
    assert.equal(extractOauthAccessToken('{"claudeAiOauth":null}'), undefined)
    assert.equal(
      extractOauthAccessToken('{"claudeAiOauth":"invalid"}'),
      undefined,
    )
    assert.equal(
      extractOauthAccessToken('{"claudeAiOauth":{"accessToken":123}}'),
      undefined,
    )
    assert.equal(
      extractOauthAccessToken('{"claudeAiOauth":{"accessToken":"jwt-abc"}}'),
      'jwt-abc',
    )
  })

  test('readClaudeOauthToken reads claudeOauthToken credential and extracts token', async () => {
    mockState.credentialValue = undefined
    assert.equal(await readClaudeOauthToken(), undefined)

    mockState.credentialValue = ''
    assert.equal(await readClaudeOauthToken(), undefined)

    mockState.credentialValue = 'bare-oauth-token'
    assert.equal(await readClaudeOauthToken(), 'bare-oauth-token')

    mockState.credentialValue = JSON.stringify({
      claudeAiOauth: { accessToken: 'envelope-jwt' },
    })
    assert.equal(await readClaudeOauthToken(), 'envelope-jwt')
    assert.deepEqual(mockState.credentialCalls, [
      'claudeOauthToken',
      'claudeOauthToken',
      'claudeOauthToken',
      'claudeOauthToken',
    ])
  })
})

describe('claude bridge formatting and CLI arg/env helpers', () => {
  test('parseClaudeCodeJson handles blank, invalid, primitive, and object stdout', () => {
    assert.equal(parseClaudeCodeJson('   \n\t '), undefined)
    assert.equal(parseClaudeCodeJson('{broken'), undefined)
    assert.equal(parseClaudeCodeJson('null'), undefined)
    assert.equal(parseClaudeCodeJson('42'), undefined)
    assert.equal(parseClaudeCodeJson('"text"'), undefined)
    assert.deepEqual(
      parseClaudeCodeJson('  {"is_error":false,"result":"hello"} \n'),
      { is_error: false, result: 'hello' },
    )
  })

  test('claudeCodeJsonToChatCompletion translates result and optional usage fields', () => {
    const withUsage = claudeCodeJsonToChatCompletion(
      {
        result: 'Answer text',
        usage: { input_tokens: 15, output_tokens: 25 },
      },
      'opus',
    )
    assert.equal(withUsage.model, 'opus')
    assert.equal(withUsage.object, 'chat.completion')
    assert.ok(withUsage.id.startsWith('chatcmpl-claude-'))
    assert.equal(withUsage.choices[0]?.message.content, 'Answer text')
    assert.deepEqual(withUsage.usage, {
      completion_tokens: 25,
      prompt_tokens: 15,
    })

    const withPartialUsage = claudeCodeJsonToChatCompletion(
      { usage: {} },
      'sonnet',
    )
    assert.equal(withPartialUsage.choices[0]?.message.content, '')
    assert.deepEqual(withPartialUsage.usage, {
      completion_tokens: 0,
      prompt_tokens: 0,
    })

    const withoutUsage = claudeCodeJsonToChatCompletion({}, 'haiku')
    assert.equal(withoutUsage.choices[0]?.message.content, '')
    assert.deepEqual(withoutUsage.usage, {
      completion_tokens: 0,
      prompt_tokens: 0,
    })
  })

  test('buildClaudeArgs builds expected CLI arguments', () => {
    assert.deepEqual(buildClaudeArgs('opus', 'high'), [
      '-p',
      '--bare',
      '--model',
      'opus',
      '--output-format',
      'json',
      '--dangerously-skip-permissions',
      '--effort',
      'high',
    ])
  })

  test('buildClaudeSpawnEnv strips loop vars and sets ANTHROPIC_API_KEY only when token is defined', t => {
    const prevBaseUrl = process.env['ANTHROPIC_BASE_URL']
    const prevPrimary = process.env['AI_BALANCER_PRIMARY_PROVIDER']
    const prevApiKey = process.env['ANTHROPIC_API_KEY']
    t.after(() => {
      if (prevBaseUrl === undefined) {
        delete process.env['ANTHROPIC_BASE_URL']
      } else {
        process.env['ANTHROPIC_BASE_URL'] = prevBaseUrl
      }
      if (prevPrimary === undefined) {
        delete process.env['AI_BALANCER_PRIMARY_PROVIDER']
      } else {
        process.env['AI_BALANCER_PRIMARY_PROVIDER'] = prevPrimary
      }
      if (prevApiKey === undefined) {
        delete process.env['ANTHROPIC_API_KEY']
      } else {
        process.env['ANTHROPIC_API_KEY'] = prevApiKey
      }
    })

    process.env['ANTHROPIC_BASE_URL'] = 'http://127.0.0.1:8082'
    process.env['AI_BALANCER_PRIMARY_PROVIDER'] = 'claude'
    delete process.env['ANTHROPIC_API_KEY']

    const withoutToken = buildClaudeSpawnEnv(undefined)
    assert.equal(withoutToken['ANTHROPIC_BASE_URL'], undefined)
    assert.equal(withoutToken['AI_BALANCER_PRIMARY_PROVIDER'], undefined)
    assert.equal(withoutToken['ANTHROPIC_API_KEY'], undefined)

    const withToken = buildClaudeSpawnEnv('oauth-secret')
    assert.equal(withToken['ANTHROPIC_BASE_URL'], undefined)
    assert.equal(withToken['AI_BALANCER_PRIMARY_PROVIDER'], undefined)
    assert.equal(withToken['ANTHROPIC_API_KEY'], 'oauth-secret')
  })
})

describe('handleClaudeCodeRequest', () => {
  const fakeReq = {} as IncomingMessage

  test('maps spawn failure, unparseable output, and CLI errors to HTTP error responses', async () => {
    mockState.spawnImpl = async () => ({
      ok: false,
      reason: 'CLI not runnable: ENOENT',
      status: 503,
    })
    const res1 = createMockResponse()
    await handleClaudeCodeRequest(
      fakeReq,
      res1.res,
      { messages: [{ content: 'hi', role: 'user' }] },
      'tok',
    )
    assert.equal(res1.statusCode, 503)
    assert.equal(
      JSON.parse(res1.body).error.message,
      'CLI not runnable: ENOENT',
    )

    mockState.spawnImpl = async () => ({ ok: true, stdout: 'not-json' })
    const res2 = createMockResponse()
    await handleClaudeCodeRequest(
      fakeReq,
      res2.res,
      { messages: [{ content: 'hi', role: 'user' }] },
      'tok',
    )
    assert.equal(res2.statusCode, 502)
    assert.equal(
      JSON.parse(res2.body).error.message,
      'Claude Code CLI produced unparseable output',
    )

    mockState.spawnImpl = async () => ({
      ok: true,
      stdout: JSON.stringify({ is_error: true, result: 'Auth expired' }),
    })
    const res3 = createMockResponse()
    await handleClaudeCodeRequest(
      fakeReq,
      res3.res,
      { messages: [{ content: 'hi', role: 'user' }] },
      'tok',
    )
    assert.equal(res3.statusCode, 502)
    assert.equal(JSON.parse(res3.body).error.message, 'Auth expired')

    mockState.spawnImpl = async () => ({
      ok: true,
      stdout: JSON.stringify({ is_error: true }),
    })
    const res4 = createMockResponse()
    await handleClaudeCodeRequest(
      fakeReq,
      res4.res,
      { messages: undefined as unknown as [] },
      'tok',
    )
    assert.equal(res4.statusCode, 502)
    assert.equal(
      JSON.parse(res4.body).error.message,
      'Claude Code CLI returned an error',
    )
  })

  test('returns buffered JSON chat completion when stream is false', async () => {
    mockState.spawnImpl = async () => ({
      ok: true,
      stdout: JSON.stringify({
        is_error: false,
        result: 'Buffered reply',
        usage: { input_tokens: 4, output_tokens: 7 },
      }),
    })
    const mockRes = createMockResponse()
    await handleClaudeCodeRequest(
      fakeReq,
      mockRes.res,
      {
        messages: [{ content: 'Say hi', role: 'user' }],
        model: 'opus',
        stream: false,
      },
      'tok-1',
    )
    assert.equal(mockRes.statusCode, 200)
    const parsed = JSON.parse(mockRes.body)
    assert.equal(parsed.model, 'opus')
    assert.equal(parsed.choices[0].message.content, 'Buffered reply')
    assert.equal(mockState.spawnCalls[0]?.command, 'claude')
    assert.equal(mockState.spawnCalls[0]?.prompt, 'Say hi')
  })

  test('streams SSE frames with and without non-empty result content', async () => {
    mockState.spawnImpl = async () => ({
      ok: true,
      stdout: JSON.stringify({ is_error: false, result: 'Streamed hello' }),
    })
    const nonEmptyRes = createMockResponse()
    await handleClaudeCodeRequest(
      fakeReq,
      nonEmptyRes.res,
      {
        messages: [{ content: 'hello', role: 'user' }],
        model: 'haiku',
        stream: true,
      },
      'tok-2',
    )
    assert.equal(nonEmptyRes.statusCode, 200)
    assert.equal(nonEmptyRes.headers['content-type'], 'text/event-stream')
    const frames = nonEmptyRes.body
      .trim()
      .split('\n\n')
      .map(line => line.replace(/^data: /, ''))
    assert.equal(frames.length, 4)
    assert.deepEqual(JSON.parse(frames[0]!).choices[0].delta, {
      role: 'assistant',
    })
    assert.deepEqual(JSON.parse(frames[1]!).choices[0].delta, {
      content: 'Streamed hello',
    })
    assert.equal(JSON.parse(frames[2]!).choices[0].finish_reason, 'stop')
    assert.equal(frames[3], '[DONE]')

    mockState.spawnImpl = async () => ({
      ok: true,
      stdout: JSON.stringify({ is_error: false }),
    })
    const emptyRes = createMockResponse()
    await handleClaudeCodeRequest(
      fakeReq,
      emptyRes.res,
      {
        messages: [{ content: 'hello', role: 'user' }],
        stream: true,
      },
      'tok-3',
    )
    const emptyFrames = emptyRes.body
      .trim()
      .split('\n\n')
      .map(line => line.replace(/^data: /, ''))
    assert.equal(emptyFrames.length, 3)
    assert.equal(emptyFrames[2], '[DONE]')
  })
})

describe('parseClaudeDoctorText and getClaudeHealth', () => {
  test('parses claude doctor output into authStatus and status', () => {
    assert.deepEqual(parseClaudeDoctorText('Not logged in'), {
      authStatus: 'missing',
      status: 'degraded',
    })
    assert.deepEqual(parseClaudeDoctorText('Please run /login to continue'), {
      authStatus: 'missing',
      status: 'degraded',
    })
    assert.deepEqual(parseClaudeDoctorText('No installation issues found'), {
      authStatus: 'ok',
      status: 'ok',
    })
    assert.deepEqual(parseClaudeDoctorText('2 issues found in config'), {
      authStatus: 'unknown',
      status: 'degraded',
    })
    assert.deepEqual(parseClaudeDoctorText('Unexpected error'), {
      authStatus: 'unknown',
      status: 'degraded',
    })
    assert.deepEqual(parseClaudeDoctorText('Status nominal'), {
      authStatus: 'unknown',
      status: 'ok',
    })
  })

  test('getClaudeHealth handles missing token, spawn failure, and doctor stdout', async () => {
    assert.deepEqual(await getClaudeHealth(undefined), {
      authStatus: 'missing',
      model: undefined,
      status: 'degraded',
    })

    mockState.spawnImpl = async () => ({
      ok: false,
      reason: 'timeout',
      status: 504,
    })
    assert.deepEqual(await getClaudeHealth('tok'), {
      authStatus: 'unknown',
      model: undefined,
      status: 'degraded',
    })

    mockState.spawnImpl = async () => ({
      ok: true,
      stdout: 'No installation issues found.',
    })
    assert.deepEqual(await getClaudeHealth('tok'), {
      authStatus: 'ok',
      model: undefined,
      status: 'ok',
    })
    assert.deepEqual(mockState.spawnCalls[1]?.args, ['doctor'])
    assert.equal(mockState.spawnCalls[1]?.options.timeoutMs, 10_000)
  })
})

describe('createClaudeCodeShimServer', () => {
  test('routes /health, /v1/models, /v1/chat/completions, and 404s', async () => {
    const server = createClaudeCodeShimServer('server-token')

    mockState.spawnImpl = async command => {
      assert.equal(command, 'claude')
      return { ok: true, stdout: 'No installation issues found' }
    }
    const healthRes = await dispatchServerRequest(server, { url: '/health' })
    assert.equal(healthRes.statusCode, 200)
    assert.deepEqual(JSON.parse(healthRes.body), {
      authStatus: 'ok',
      status: 'ok',
    })

    const modelsRes = await dispatchServerRequest(server, { url: '/v1/models' })
    assert.equal(modelsRes.statusCode, 200)
    const modelsJson = JSON.parse(modelsRes.body) as {
      data: Array<{ id: string }>
      object: string
    }
    assert.equal(modelsJson.object, 'list')
    assert.deepEqual(
      modelsJson.data.map(entry => entry.id),
      CLAUDE_SHIM_MODEL_IDS,
    )

    const emptyBodyRes = await dispatchServerRequest(server, {
      body: '',
      method: 'POST',
      url: '/v1/chat/completions',
    })
    assert.equal(emptyBodyRes.statusCode, 400)
    assert.equal(
      JSON.parse(emptyBodyRes.body).error.message,
      'Missing request body',
    )

    const nullBodyRes = await dispatchServerRequest(server, {
      body: 'null',
      method: 'POST',
      url: '/v1/chat/completions',
    })
    assert.equal(nullBodyRes.statusCode, 400)
    assert.equal(
      JSON.parse(nullBodyRes.body).error.message,
      'Missing request body',
    )

    const invalidBodyRes = await dispatchServerRequest(server, {
      body: JSON.stringify({ messages: 'not-an-array' }),
      method: 'POST',
      url: '/v1/chat/completions',
    })
    assert.equal(invalidBodyRes.statusCode, 400)
    assert.equal(
      JSON.parse(invalidBodyRes.body).error.message,
      'Invalid request body',
    )

    mockState.spawnImpl = async () => ({
      ok: true,
      stdout: JSON.stringify({ is_error: false, result: 'OK from server' }),
    })
    const chatRes = await dispatchServerRequest(server, {
      body: JSON.stringify({
        messages: [{ content: 'ping', role: 'user' }],
      }),
      method: 'POST',
      url: '/v1/chat/completions',
    })
    assert.equal(chatRes.statusCode, 200)
    assert.equal(
      JSON.parse(chatRes.body).choices[0].message.content,
      'OK from server',
    )

    const wrongMethodRes = await dispatchServerRequest(server, {
      method: 'GET',
      url: '/v1/chat/completions',
    })
    assert.equal(wrongMethodRes.statusCode, 404)

    const missingUrlRes = await dispatchServerRequest(server, {
      url: undefined,
    })
    assert.equal(missingUrlRes.statusCode, 404)
    assert.equal(JSON.parse(missingUrlRes.body).error.message, 'Not found')
  })
})

describe('main and CLI entrypoint', () => {
  test('main sets exitCode = 1 when OAuth token is missing', async t => {
    mockState.credentialValue = undefined
    const prevExitCode = process.exitCode
    let stderrOutput = ''
    t.mock.method(
      process.stderr,
      'write',
      (chunk: string | Uint8Array): boolean => {
        stderrOutput += chunk.toString()
        return true
      },
    )
    t.after(() => {
      process.exitCode = prevExitCode
    })

    process.exitCode = undefined
    await main()
    assert.equal(process.exitCode, 1)
    assert.ok(stderrOutput.includes('could not read OAuth token from keychain'))
  })

  test('main starts server on parsed port and shuts down cleanly on SIGTERM/SIGINT', async t => {
    mockState.credentialValue = 'main-oauth-token'
    const prevArgv = process.argv
    t.after(() => {
      process.argv = prevArgv
    })
    process.argv = ['node', 'claude.mts', '--port', '9191']

    let startedPort: number | undefined
    let startedServer: Server | undefined
    let stoppedServer: Server | undefined
    mockState.startServerImpl = async (server, port) => {
      startedServer = server
      startedPort = port
    }
    mockState.stopServerImpl = async server => {
      stoppedServer = server
    }

    const signalHandlers = new Map<string, () => void>()
    const origOn = process.on.bind(process)
    t.mock.method(
      process,
      'on',
      (
        event: string | symbol,
        listener: (...args: unknown[]) => void,
      ): NodeJS.Process => {
        if (event === 'SIGTERM' || event === 'SIGINT') {
          signalHandlers.set(event, listener as () => void)
          return process
        }
        return origOn(event, listener)
      },
    )

    const exitCodes: Array<number | string | null | undefined> = []
    t.mock.method(
      process,
      'exit',
      (code?: number | string | null | undefined): never => {
        exitCodes.push(code)
        return undefined as never
      },
    )

    await main()

    assert.equal(startedPort, 9191)
    assert.ok(startedServer)
    assert.deepEqual(mockState.scriptStdoutChunks, [
      'claude-code-shim listening on 127.0.0.1:9191\n',
    ])
    assert.ok(signalHandlers.has('SIGTERM'))
    assert.ok(signalHandlers.has('SIGINT'))

    signalHandlers.get('SIGTERM')?.()
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(stoppedServer, startedServer)
    assert.deepEqual(exitCodes, [0])
  })

  test('CLI entrypoint executes cleanly in subprocess via registerHooks preload', t => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-claude-bridge-'))
    t.after(() => rmSync(tmp, { recursive: true, force: true }))

    const credsMockPath = path.join(tmp, 'creds-mock.mjs')
    const preloadPath = path.join(tmp, 'preload.mjs')

    writeFileSync(
      credsMockPath,
      `export const CLAUDE_KEYCHAIN_ACCOUNT = 'claudeAiOauth'
export const CLAUDE_KEYCHAIN_SERVICE = 'Claude Code-credentials'
export async function readCredential() {
  return process.env.VOWEN_TEST_CLAUDE_TOKEN || undefined
}
`,
    )
    writeFileSync(
      preloadPath,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      specifier === '../provider/credentials.mts' &&
      ctx.parentURL?.endsWith('/bridge/claude.mts')
    ) {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(credsMockPath).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
    )

    const claudeEntry = path.resolve(
      process.cwd(),
      '.vowen/scripts/ai/bridge/claude.mts',
    )
    const describeRes = spawnSync(
      process.execPath,
      ['--import', preloadPath, claudeEntry, '--describe', '--json'],
      { encoding: 'utf8' },
    )
    assert.equal(describeRes.status, 0, describeRes.stderr)
    const manifest = JSON.parse(describeRes.stdout) as { description?: string }
    assert.ok(manifest.description?.includes('OpenAI chat-completions API'))

    const missingTokenRes = spawnSync(
      process.execPath,
      ['--import', preloadPath, claudeEntry],
      {
        encoding: 'utf8',
        env: { ...process.env, VOWEN_TEST_CLAUDE_TOKEN: '' },
      },
    )
    assert.equal(missingTokenRes.status, 1)
    assert.ok(
      missingTokenRes.stderr.includes(
        'could not read OAuth token from keychain',
      ),
    )
  })
})
