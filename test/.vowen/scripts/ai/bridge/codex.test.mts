import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it, mock } from 'node:test'
import { pathToFileURL } from 'node:url'

import { Value } from '@sinclair/typebox/value'

import { spawnSync } from '../../../../../.vowen/scripts/process/child-process.mts'
import type { CliSpawnResult } from '../../../../../.vowen/scripts/ai/bridge/util.mts'

interface CodexMockState {
  codexHome: string
  spawnCli?:
    | ((
        command: string,
        args: readonly string[],
        prompt: string,
        options?: Record<string, unknown>,
      ) => Promise<CliSpawnResult>)
    | undefined
  startServer?: ((server: unknown, port: number) => Promise<void>) | undefined
  stopServer?: ((server: unknown) => Promise<void>) | undefined
  writeScriptStdout?: ((chunk: string) => boolean) | undefined
}

const tmpCodexHome = mkdtempSync(path.join(os.tmpdir(), 'vowen-codex-home-'))
after(() => {
  rmSync(tmpCodexHome, { force: true, recursive: true })
})

const MOCK_KEY = Symbol.for('vowen.codex.test.mocks')
const mockState: CodexMockState = {
  codexHome: tmpCodexHome,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_PATH = path.join(SCRIPTS_DIR, 'ai/bridge/codex.mts')
const TARGET_URL = pathToFileURL(TARGET_PATH).href
const UTIL_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/bridge/util.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const MOCK_QUERY = '?codex-test-mock=1'

const UTIL_WRAPPER_SOURCE = `
import * as realUtil from ${JSON.stringify(UTIL_URL)}
const state = globalThis[Symbol.for('vowen.codex.test.mocks')]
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
} = realUtil
export async function spawnCli(command, args, prompt, options) {
  if (!state.spawnCli) {
    throw new Error('Unexpected unmocked spawnCli: ' + command)
  }
  return state.spawnCli(command, args, prompt, options)
}
export async function startServer(server, port) {
  if (state.startServer) {
    return state.startServer(server, port)
  }
  return realUtil.startServer(server, port)
}
export async function stopServer(server) {
  if (state.stopServer) {
    return state.stopServer(server)
  }
  return realUtil.stopServer(server)
}
`

const PATHS_WRAPPER_SOURCE = `
const state = globalThis[Symbol.for('vowen.codex.test.mocks')]
export const CODEX_HOME = state.codexHome
`

const SCRIPT_OUTPUT_WRAPPER_SOURCE = `
import * as realScriptOutput from ${JSON.stringify(SCRIPT_OUTPUT_URL)}
const state = globalThis[Symbol.for('vowen.codex.test.mocks')]
export function writeScriptStdout(...args) {
  if (state.writeScriptStdout) {
    return state.writeScriptStdout(...args)
  }
  return realScriptOutput.writeScriptStdout(...args)
}
`

registerHooks({
  load(url, context, nextLoad) {
    if (url === `${UTIL_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: UTIL_WRAPPER_SOURCE,
      }
    }
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: PATHS_WRAPPER_SOURCE,
      }
    }
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: SCRIPT_OUTPUT_WRAPPER_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === UTIL_URL ||
        resolved.url === PATHS_URL ||
        resolved.url === SCRIPT_OUTPUT_URL
      ) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const {
  buildCodexArgs,
  clearCodexHealthCache,
  CODEX_MODELS,
  CodexItemEventSchema,
  codexCredentialStoreHealth,
  codexItemsToText,
  codexJsonlToChatCompletion,
  CodexTurnCompletedSchema,
  createCodexShimServer,
  DEFAULT_CODEX_MODEL,
  DEFAULT_CODEX_SHIM_PORT,
  getCodexHealth,
  handleCodexRequest,
  main,
  parseCodexDoctorJson,
  parseCodexJsonl,
} = await import('../../../../../.vowen/scripts/ai/bridge/codex.mts')

interface FakeResponseCapture {
  readonly chunks: string[]
  readonly done: Promise<void>
  readonly res: ServerResponse
  body: () => string
  headers: Record<string, string>
  statusCode: number
}

function createFakeResponse(): FakeResponseCapture {
  const chunks: string[] = []
  let resolveDone!: () => void
  const done = new Promise<void>(resolve => {
    resolveDone = resolve
  })
  const capture: FakeResponseCapture = {
    body: () => chunks.join(''),
    chunks,
    done,
    headers: {},
    res: undefined as unknown as ServerResponse,
    statusCode: 0,
  }
  const fakeRes = {
    destroyed: false,
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) {
        chunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'))
      }
      fakeRes.writableEnded = true
      resolveDone()
      return fakeRes
    },
    headersSent: false,
    writableEnded: false,
    write(chunk: string | Buffer) {
      chunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'))
      return true
    },
    writeHead(status: number, headers?: Record<string, string>) {
      capture.statusCode = status
      capture.headers = headers ?? {}
      fakeRes.headersSent = true
      return fakeRes
    },
  }
  capture.res = fakeRes as unknown as ServerResponse
  return capture
}

function createFakeRequest(options: {
  body?: string | undefined
  method?: string | undefined
  url?: string | undefined
}): IncomingMessage {
  const req = new EventEmitter() as IncomingMessage & {
    method: string
    url: string | undefined
  }
  req.method = options.method ?? 'GET'
  req.url = options.url
  setImmediate(() => {
    if (options.body !== undefined) {
      req.emit('data', Buffer.from(options.body, 'utf8'))
    }
    req.emit('end')
  })
  return req
}

describe('codex bridge shim', () => {
  beforeEach(() => {
    mockState.spawnCli = undefined
    mockState.startServer = undefined
    mockState.stopServer = undefined
    mockState.writeScriptStdout = undefined
    clearCodexHealthCache()
    rmSync(path.join(tmpCodexHome, 'auth.json'), { force: true })
  })

  it('exports expected constants and TypeBox schemas', () => {
    assert.equal(DEFAULT_CODEX_SHIM_PORT, 8081)
    assert.equal(DEFAULT_CODEX_MODEL, 'gpt-6-luna')
    assert.deepEqual(CODEX_MODELS, ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6-sol'])

    assert.equal(
      Value.Check(CodexItemEventSchema, {
        item: { text: 'hi', type: 'agent_message' },
        type: 'item.completed',
      }),
      true,
    )
    assert.equal(
      Value.Check(CodexTurnCompletedSchema, {
        type: 'turn.completed',
        usage: { input_tokens: 1, output_tokens: 2 },
      }),
      true,
    )
  })

  it('parses Codex JSONL streams, skipping invalid lines and non-message items', () => {
    const stdout = [
      '',
      '   ',
      '{malformed-json',
      'null',
      '"string-line"',
      JSON.stringify({ type: 'thread.started' }),
      JSON.stringify({ item: null, type: 'item.completed' }),
      JSON.stringify({ item: 'bad', type: 'item.completed' }),
      JSON.stringify({
        item: { text: 'think', type: 'reasoning' },
        type: 'item.completed',
      }),
      JSON.stringify({
        item: { text: 'Hello ', type: 'agent_message' },
        type: 'item.completed',
      }),
      JSON.stringify({
        item: { text: 42, type: 'agent_message' },
        type: 'item.completed',
      }),
      JSON.stringify({
        item: { text: 'world!', type: 'agent_message' },
        type: 'item.completed',
      }),
      JSON.stringify({ type: 'turn.completed', usage: null }),
      JSON.stringify({
        type: 'turn.completed',
        usage: { input_tokens: 12, output_tokens: 34 },
      }),
      JSON.stringify({ type: 'turn.completed', usage: null }),
    ].join('\r\n')

    const parsed = parseCodexJsonl(stdout)
    assert.equal(parsed.items.length, 3)
    assert.deepEqual(parsed.items[0], {
      item: { text: 'Hello ', type: 'agent_message' },
      type: 'item.completed',
    })
    assert.deepEqual(parsed.items[1], {
      item: { text: '', type: 'agent_message' },
      type: 'item.completed',
    })
    assert.deepEqual(parsed.usage, {
      completion_tokens: 34,
      prompt_tokens: 12,
    })
    assert.equal(codexItemsToText(parsed.items), 'Hello world!')

    const fallbackUsage = parseCodexJsonl(
      JSON.stringify({
        type: 'turn.completed',
        usage: { input_tokens: 'bad' },
      }),
    )
    assert.deepEqual(fallbackUsage.usage, {
      completion_tokens: 0,
      prompt_tokens: 0,
    })
  })

  it('builds codex exec CLI args and converts JSONL to chat completion', () => {
    assert.deepEqual(buildCodexArgs('gpt-6.1-terra', 'high'), [
      'exec',
      '-m',
      'gpt-6.1-terra',
      '-c',
      'model_reasoning_effort="high"',
      '-s',
      'read-only',
      '--json',
      '--skip-git-repo-check',
    ])

    const stdout = [
      JSON.stringify({
        item: { text: 'Result text', type: 'agent_message' },
        type: 'item.completed',
      }),
      JSON.stringify({
        type: 'turn.completed',
        usage: { input_tokens: 5, output_tokens: 7 },
      }),
    ].join('\n')

    const completion = codexJsonlToChatCompletion(stdout, 'gpt-6-sol')
    assert.ok(completion.id.startsWith('chatcmpl-codex-'))
    assert.equal(completion.model, 'gpt-6-sol')
    assert.equal(completion.object, 'chat.completion')
    assert.equal(completion.choices[0]?.message.content, 'Result text')
    assert.deepEqual(completion.usage, {
      completion_tokens: 7,
      prompt_tokens: 5,
    })
  })

  it('handles non-streaming, streaming, and CLI failure requests', async () => {
    const calls: Array<{
      args: readonly string[]
      command: string
      prompt: string
    }> = []

    mockState.spawnCli = async (command, args, prompt) => {
      calls.push({ args, command, prompt })
      return {
        ok: true,
        stdout: [
          JSON.stringify({
            item: { text: '', type: 'agent_message' },
            type: 'item.completed',
          }),
          JSON.stringify({
            item: { text: 'Part 1 ', type: 'agent_message' },
            type: 'item.completed',
          }),
          JSON.stringify({
            item: { text: 'Part 2', type: 'agent_message' },
            type: 'item.completed',
          }),
          JSON.stringify({
            type: 'turn.completed',
            usage: { input_tokens: 3, output_tokens: 4 },
          }),
        ].join('\n'),
      }
    }

    // 1. Non-streaming with defaults and missing messages fallback
    const nonStreamCapture = createFakeResponse()
    await handleCodexRequest(
      {} as IncomingMessage,
      nonStreamCapture.res,
      {} as never,
    )
    assert.equal(nonStreamCapture.statusCode, 200)
    const json = JSON.parse(nonStreamCapture.body()) as {
      choices: Array<{ message: { content: string } }>
      model: string
    }
    assert.equal(json.model, DEFAULT_CODEX_MODEL)
    assert.equal(json.choices[0]?.message.content, 'Part 1 Part 2')
    assert.equal(calls[0]?.command, 'codex')
    assert.deepEqual(calls[0]?.args, buildCodexArgs(DEFAULT_CODEX_MODEL, 'low'))
    assert.equal(calls[0]?.prompt, '')

    // 2. Streaming with explicit model and effort
    const streamCapture = createFakeResponse()
    await handleCodexRequest({} as IncomingMessage, streamCapture.res, {
      messages: [{ content: 'Hi codex', role: 'user' }],
      model: 'gpt-6.1-terra',
      reasoning_effort: 'high',
      stream: true,
    } as never)
    await streamCapture.done
    assert.equal(streamCapture.statusCode, 200)
    assert.equal(streamCapture.headers['content-type'], 'text/event-stream')
    const body = streamCapture.body()
    assert.ok(body.includes('"role":"assistant"'))
    assert.ok(body.includes('"content":"Part 1 "'))
    assert.ok(body.includes('"content":"Part 2"'))
    assert.ok(body.includes('"finish_reason":"stop"'))
    assert.ok(body.endsWith('data: [DONE]\n\n'))

    // 3. CLI spawn error -> error JSON response
    mockState.spawnCli = async () => ({
      ok: false,
      reason: 'CLI not runnable: ENOENT',
      status: 503,
    })
    const errCapture = createFakeResponse()
    await handleCodexRequest({} as IncomingMessage, errCapture.res, {
      messages: [{ content: 'Hi', role: 'user' }],
    })
    assert.equal(errCapture.statusCode, 503)
    const errJson = JSON.parse(errCapture.body()) as {
      error: { code: number; message: string }
    }
    assert.equal(errJson.error.code, 503)
    assert.equal(errJson.error.message, 'CLI not runnable: ENOENT')
  })

  it('parses codex doctor JSON across valid, degraded, and malformed inputs', () => {
    assert.deepEqual(parseCodexDoctorJson('{bad'), {
      authStatus: 'unknown',
      model: undefined,
    })
    assert.deepEqual(parseCodexDoctorJson('null'), {
      authStatus: 'unknown',
      model: undefined,
    })
    assert.deepEqual(parseCodexDoctorJson(JSON.stringify({ checks: null })), {
      authStatus: 'unknown',
      model: undefined,
    })
    assert.deepEqual(parseCodexDoctorJson(JSON.stringify({ checks: {} })), {
      authStatus: 'unknown',
      model: undefined,
    })
    assert.deepEqual(
      parseCodexDoctorJson(
        JSON.stringify({
          checks: {
            'auth.credentials': { status: 'warning' },
            'config.load': { details: null },
          },
        }),
      ),
      { authStatus: 'missing', model: undefined },
    )
    assert.deepEqual(
      parseCodexDoctorJson(
        JSON.stringify({
          checks: {
            'auth.credentials': { status: 'ok' },
            'config.load': { details: { model: 123 } },
          },
        }),
      ),
      { authStatus: 'ok', model: undefined },
    )
    assert.deepEqual(
      parseCodexDoctorJson(
        JSON.stringify({
          checks: {
            'auth.credentials': { status: 'ok' },
            'config.load': { details: { model: 'gpt-6-luna' } },
          },
        }),
      ),
      { authStatus: 'ok', model: 'gpt-6-luna' },
    )
  })

  it('computes credential store health and caches background doctor health probes', async t => {
    assert.deepEqual(codexCredentialStoreHealth(true), {
      authStatus: 'ok',
      model: undefined,
      status: 'ok',
    })
    assert.deepEqual(codexCredentialStoreHealth(false), {
      authStatus: 'missing',
      model: undefined,
      status: 'degraded',
    })

    let resolveSpawn!: (value: CliSpawnResult) => void
    let spawnCount = 0
    mockState.spawnCli = (command, args, prompt, options) => {
      spawnCount += 1
      assert.equal(command, 'codex')
      assert.deepEqual(args, ['doctor', '--json'])
      assert.equal(prompt, '')
      assert.deepEqual(options, { timeoutMs: 10_000 })
      return new Promise(resolve => {
        resolveSpawn = resolve
      })
    }

    // 1. Cache miss without auth.json triggers background refresh and returns missing/degraded
    const first = await getCodexHealth()
    assert.deepEqual(first, {
      authStatus: 'missing',
      model: undefined,
      status: 'degraded',
    })
    assert.equal(spawnCount, 1)

    // 2. Concurrent call while refresh in flight hits deduplication guard and sees auth.json
    writeFileSync(path.join(tmpCodexHome, 'auth.json'), '{}', 'utf8')
    const second = await getCodexHealth()
    assert.deepEqual(second, {
      authStatus: 'ok',
      model: undefined,
      status: 'ok',
    })
    assert.equal(spawnCount, 1)

    // 3. Resolve background doctor ok -> subsequent call hits cache
    resolveSpawn({
      ok: true,
      stdout: JSON.stringify({
        checks: {
          'auth.credentials': { status: 'ok' },
          'config.load': { details: { model: 'gpt-6-luna' } },
        },
      }),
    })
    await new Promise(resolve => setImmediate(resolve))

    const cached = await getCodexHealth()
    assert.deepEqual(
      { ...cached },
      {
        authStatus: 'ok',
        model: 'gpt-6-luna',
        status: 'ok',
      },
    )
    assert.equal(spawnCount, 1)

    // 4. Expired cache triggers a new refresh; test doctor ok with missing auth
    let now = Date.now() + 120_000
    const nowStub = mock.method(Date, 'now', () => now)
    t.after(() => nowStub.mock.restore())

    mockState.spawnCli = async () => ({
      ok: true,
      stdout: JSON.stringify({
        checks: { 'auth.credentials': { status: 'error' } },
      }),
    })
    await getCodexHealth()
    await new Promise(resolve => setImmediate(resolve))
    const degradedCached = await getCodexHealth()
    assert.deepEqual(
      { ...degradedCached },
      {
        authStatus: 'missing',
        model: undefined,
        status: 'degraded',
      },
    )

    // 5. Clear cache and test spawnCli failure -> unknown/degraded
    clearCodexHealthCache()
    mockState.spawnCli = async () => ({
      ok: false,
      reason: 'doctor failed',
      status: 502,
    })
    await getCodexHealth()
    await new Promise(resolve => setImmediate(resolve))
    now += 100
    const failedCached = await getCodexHealth()
    assert.deepEqual(
      { ...failedCached },
      {
        authStatus: 'unknown',
        model: undefined,
        status: 'degraded',
      },
    )
  })

  it('routes health, models, chat completions, and 404 on createCodexShimServer', async () => {
    const server = createCodexShimServer()

    async function dispatch(options: {
      body?: string | undefined
      method?: string | undefined
      url?: string | undefined
    }): Promise<FakeResponseCapture> {
      const req = createFakeRequest(options)
      const resCapture = createFakeResponse()
      server.emit('request', req, resCapture.res)
      await resCapture.done
      return resCapture
    }

    // Undefined URL -> 404
    const noUrl = await dispatch({ method: 'GET', url: undefined })
    assert.equal(noUrl.statusCode, 404)

    // Unknown route -> 404
    const unknown = await dispatch({ method: 'GET', url: '/nope' })
    assert.equal(unknown.statusCode, 404)

    // Wrong method on /v1/chat/completions -> 404
    const wrongMethod = await dispatch({
      method: 'GET',
      url: '/v1/chat/completions',
    })
    assert.equal(wrongMethod.statusCode, 404)

    // /health
    mockState.spawnCli = async () => ({ ok: false, reason: 'x', status: 503 })
    const health = await dispatch({ method: 'GET', url: '/health' })
    assert.equal(health.statusCode, 200)
    assert.deepEqual(JSON.parse(health.body()), {
      authStatus: 'missing',
      status: 'degraded',
    })

    // /v1/models
    const models = await dispatch({ method: 'GET', url: '/v1/models' })
    assert.equal(models.statusCode, 200)
    const modelsJson = JSON.parse(models.body()) as {
      data: Array<{ id: string }>
    }
    assert.deepEqual(
      modelsJson.data.map(d => d.id),
      [...CODEX_MODELS],
    )

    // Missing / null body -> 400
    const emptyBody = await dispatch({
      body: '',
      method: 'POST',
      url: '/v1/chat/completions',
    })
    assert.equal(emptyBody.statusCode, 400)
    assert.match(emptyBody.body(), /Missing request body/)

    const nullBody = await dispatch({
      body: 'null',
      method: 'POST',
      url: '/v1/chat/completions',
    })
    assert.equal(nullBody.statusCode, 400)
    assert.match(nullBody.body(), /Missing request body/)

    // Invalid schema body -> 400
    const invalidBody = await dispatch({
      body: JSON.stringify({ model: 'gpt-6-luna' }),
      method: 'POST',
      url: '/v1/chat/completions',
    })
    assert.equal(invalidBody.statusCode, 400)
    assert.match(invalidBody.body(), /Invalid request body/)

    // Valid POST /v1/chat/completions -> 200
    mockState.spawnCli = async () => ({
      ok: true,
      stdout: JSON.stringify({
        item: { text: 'HTTP ok', type: 'agent_message' },
        type: 'item.completed',
      }),
    })
    const okPost = await dispatch({
      body: JSON.stringify({
        messages: [{ content: 'ping', role: 'user' }],
      }),
      method: 'POST',
      url: '/v1/chat/completions',
    })
    assert.equal(okPost.statusCode, 200)
    const postJson = JSON.parse(okPost.body()) as {
      choices: Array<{ message: { content: string } }>
    }
    assert.equal(postJson.choices[0]?.message.content, 'HTTP ok')
  })

  it('starts server, prints listening message, and shuts down on SIGTERM/SIGINT in main()', async t => {
    const prevArgv = process.argv
    process.argv = ['node', TARGET_PATH, '--port', '9191']
    t.after(() => {
      process.argv = prevArgv
    })

    let startedPort: number | undefined
    let stopped = false
    mockState.startServer = async (_server, port) => {
      startedPort = port
    }
    mockState.stopServer = async () => {
      stopped = true
    }

    const stdoutWrites: string[] = []
    mockState.writeScriptStdout = (chunk: string) => {
      stdoutWrites.push(chunk)
      return true
    }

    let exitCode: number | string | undefined
    const exitStub = mock.method(process, 'exit', ((
      code?: number | string | null,
    ) => {
      exitCode = code ?? 0
    }) as never)
    t.after(() => exitStub.mock.restore())

    const sigtermBefore = new Set(process.listeners('SIGTERM'))
    const sigintBefore = new Set(process.listeners('SIGINT'))

    await main()

    const addedSigterm = process
      .listeners('SIGTERM')
      .filter(fn => !sigtermBefore.has(fn))
    const addedSigint = process
      .listeners('SIGINT')
      .filter(fn => !sigintBefore.has(fn))
    t.after(() => {
      for (const fn of addedSigterm) {
        process.off('SIGTERM', fn)
      }
      for (const fn of addedSigint) {
        process.off('SIGINT', fn)
      }
    })

    assert.equal(startedPort, 9191)
    assert.equal(
      stdoutWrites.join(''),
      'codex-shim listening on 127.0.0.1:9191\n',
    )
    assert.equal(addedSigterm.length, 1)
    assert.equal(addedSigint.length, 1)

    addedSigterm[0]!('SIGTERM')
    await new Promise(resolve => setImmediate(resolve))

    assert.equal(stopped, true)
    assert.equal(exitCode, 0)
  })

  it('supports CLI --describe --json and --help via entrypoint', () => {
    const describeRes = spawnSync(
      process.execPath,
      [TARGET_PATH, '--describe', '--json'],
      { stdioString: true },
    )
    assert.equal(describeRes.status, 0)
    const manifest = JSON.parse(describeRes.stdout) as { description: string }
    assert.match(manifest.description, /codex exec/)

    const helpRes = spawnSync(process.execPath, [TARGET_PATH, '--help'], {
      stdioString: true,
    })
    assert.equal(helpRes.status, 0)
    assert.match(helpRes.stdout, /--port/)
  })
})
