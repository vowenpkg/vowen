import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { PassThrough } from 'node:stream'
import { beforeEach, describe, it, mock } from 'node:test'
import { pathToFileURL } from 'node:url'

interface SpawnMockCall {
  args: string[]
  command: string
  options: Record<string, unknown>
}

interface SpawnMockOutcome {
  code?: number | null | undefined
  error?: unknown
  stdin?: { end: () => void; write: (chunk: string) => void } | null | undefined
  stdout?: unknown
  stderr?: unknown
}

interface UtilMockState {
  lastRequestListener?:
    | ((req: IncomingMessage, res: ServerResponse) => void)
    | undefined
  managedClients: Map<string, string | undefined>
  spawnCalls: SpawnMockCall[]
  spawnOutcome?: SpawnMockOutcome | undefined
}

const MOCK_KEY = Symbol.for('vowen.ai.bridge.util.test.mocks')
const mockState: UtilMockState = {
  lastRequestListener: undefined,
  managedClients: new Map(),
  spawnCalls: [],
  spawnOutcome: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/bridge/util.mts'),
).href

const MOCK_SPECS = new Map<string, string>([
  ['node:http', 'vowen-mock://bridge-util/http.mts'],
  [
    '../../process/child-process.mts',
    'vowen-mock://bridge-util/child-process.mts',
  ],
  [
    '../../setup/ai-clients/tools.mts',
    'vowen-mock://bridge-util/ai-client-tools.mts',
  ],
])

const realChildProcessUrl = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href

const WRAPPER_SOURCES = new Map<string, string>([
  [
    'vowen-mock://bridge-util/http.mts',
    `
import { EventEmitter } from 'node:events'
const state = globalThis[Symbol.for('vowen.ai.bridge.util.test.mocks')]
export function createServer(listener) {
  state.lastRequestListener = listener
  const server = new EventEmitter()
  server.listen = (_port, _host, cb) => {
    if (cb) queueMicrotask(cb)
    return server
  }
  server.close = cb => {
    if (cb) queueMicrotask(cb)
    return server
  }
  return server
}
`,
  ],
  [
    'vowen-mock://bridge-util/child-process.mts',
    `
import { isSpawnError } from '${realChildProcessUrl}'
export { isSpawnError }
const state = globalThis[Symbol.for('vowen.ai.bridge.util.test.mocks')]
export function spawn(command, args, options) {
  state.spawnCalls.push({ command, args, options })
  const outcome = state.spawnOutcome ?? { code: 0, stdout: '', stderr: '' }
  const defaultStdin = {
    chunks: [],
    write(chunk) { this.chunks.push(chunk) },
    end() {},
  }
  const stdin = outcome.stdin === undefined ? defaultStdin : outcome.stdin
  const promise = outcome.error !== undefined
    ? Promise.reject(outcome.error)
    : Promise.resolve({
        code: outcome.code ?? 0,
        signal: null,
        stdout: outcome.stdout ?? '',
        stderr: outcome.stderr ?? '',
        process: { stdin },
      })
  Object.defineProperty(promise, 'process', { value: { stdin } })
  return promise
}
`,
  ],
  [
    'vowen-mock://bridge-util/ai-client-tools.mts',
    `
const state = globalThis[Symbol.for('vowen.ai.bridge.util.test.mocks')]
export function resolveManagedAiClient(command) {
  return state.managedClients.get(command)
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const mockUrl = MOCK_SPECS.get(specifier)
      if (mockUrl !== undefined) {
        return { format: 'module', shortCircuit: true, url: mockUrl }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
})

const {
  buildChatCompletionChunk,
  buildChatCompletionResponse,
  createLoopbackServer,
  DEFAULT_SPAWN_TIMEOUT_MS,
  EFFORT_LEVELS,
  extractEffort,
  extractModel,
  extractPromptFromMessages,
  extractStream,
  firstLine,
  generateResponseId,
  handleHealthRequest,
  handleModelsRequest,
  LOOPBACK_HOST,
  messageToText,
  parseOpenAIChatRequest,
  probeHealth,
  readJsonBody,
  respondError,
  respondJson,
  shimBaseUrl,
  spawnCli,
  SSE_DONE,
  startServer,
  stopServer,
  thinkEffortFromText,
  toSseFrame,
} = await import('../../../../../.vowen/scripts/ai/bridge/util.mts')
import type {
  ChatMessage,
  OpenAIChatRequest,
} from '../../../../../.vowen/scripts/ai/bridge/util.mts'

function createMockResponse() {
  let statusCode = 0
  let headers: Record<string, string> = {}
  let body = ''
  const res = {
    destroyed: false,
    headersSent: false,
    writableEnded: false,
    writeHead(status: number, hdrs: Record<string, string>) {
      statusCode = status
      headers = hdrs
      res.headersSent = true
    },
    end(chunk?: string) {
      if (chunk !== undefined) {
        body += chunk
      }
      res.writableEnded = true
    },
    get statusCode() {
      return statusCode
    },
    get headers() {
      return headers
    },
    get body() {
      return body
    },
  }
  return res
}

describe('ai/bridge/util', () => {
  beforeEach(() => {
    mockState.lastRequestListener = undefined
    mockState.managedClients.clear()
    mockState.spawnCalls.length = 0
    mockState.spawnOutcome = undefined
  })

  it('exports constants and parses OpenAI chat requests', () => {
    assert.deepEqual(EFFORT_LEVELS, ['low', 'medium', 'high', 'xhigh', 'max'])
    assert.equal(DEFAULT_SPAWN_TIMEOUT_MS, 120_000)
    assert.equal(SSE_DONE, 'data: [DONE]\n\n')
    assert.equal(LOOPBACK_HOST, '127.0.0.1')
    assert.equal(shimBaseUrl(8080), 'http://127.0.0.1:8080')

    assert.equal(parseOpenAIChatRequest(null), undefined)
    assert.equal(parseOpenAIChatRequest({ messages: 'bad' }), undefined)
    assert.equal(
      parseOpenAIChatRequest({ max_tokens: 1.5, messages: [] }),
      undefined,
    )

    const valid = {
      max_tokens: 128,
      messages: [
        { content: 'hello', role: 'user' },
        { content: [{ text: 'part', type: 'text' }], role: 'assistant' },
      ],
      model: 'gpt-5',
      stream: true,
    }
    assert.deepEqual(parseOpenAIChatRequest(valid), valid)
  })

  it('extracts text, prompt, model, and stream flags from messages', () => {
    assert.equal(messageToText({ content: 'plain', role: 'user' }), 'plain')
    assert.equal(
      messageToText({
        content: [
          null,
          'ignored',
          { type: 'image_url', url: 'https://example.com' },
          { text: 123, type: 'text' },
          { text: 'hello ', type: 'text' },
          { text: 'world', type: 'text' },
        ],
        role: 'user',
      }),
      'hello world',
    )
    assert.equal(
      messageToText({ content: 42 as unknown as string, role: 'user' }),
      '',
    )

    const prompt = extractPromptFromMessages([
      { content: '', role: 'user' },
      { content: [{ type: 'image_url' }], role: 'user' },
      { content: 'be concise', role: 'system' },
      { content: 'hi there', role: 'user' },
      { content: 'how can I help?', role: 'assistant' },
    ])
    assert.equal(
      prompt,
      'System: be concise\nhi there\nAssistant: how can I help?',
    )

    assert.equal(
      extractModel({ messages: [] }, 'fallback-model'),
      'fallback-model',
    )
    assert.equal(
      extractModel({ messages: [], model: 'explicit-model' }, 'fallback-model'),
      'explicit-model',
    )
    assert.equal(extractStream({ messages: [] }), false)
    assert.equal(extractStream({ messages: [], stream: false }), false)
    assert.equal(extractStream({ messages: [], stream: true }), true)
  })

  it('detects thinking effort triggers and respects word/path boundaries', () => {
    assert.equal(thinkEffortFromText('please ultrathink this'), 'max')
    assert.equal(thinkEffortFromText('MEGATHINK now'), 'max')
    assert.equal(thinkEffortFromText('think harder about it'), 'max')
    assert.equal(thinkEffortFromText('think hard about it'), 'xhigh')
    assert.equal(thinkEffortFromText('let me think carefully'), 'high')

    assert.equal(thinkEffortFromText('check ~/ultrathink/x'), undefined)
    assert.equal(thinkEffortFromText('open C:\\ultrathink\\y'), undefined)
    assert.equal(thinkEffortFromText('read ultrathink.md'), undefined)
    assert.equal(thinkEffortFromText('myultrathink'), undefined)

    assert.equal(
      extractEffort({
        messages: [{ content: 'think', role: 'user' }],
        reasoning_effort: 'low',
      } as OpenAIChatRequest),
      'low',
    )
    assert.equal(
      extractEffort({
        messages: [{ content: 'think hard', role: 'user' }],
        reasoning_effort: 'invalid-level',
      } as OpenAIChatRequest),
      'xhigh',
    )
    assert.equal(
      extractEffort(
        { messages: undefined as unknown as ChatMessage[] },
        { fallback: 'high' },
      ),
      'high',
    )
    assert.equal(
      extractEffort({ messages: [{ content: 'hello', role: 'user' }] }),
      'medium',
    )
  })

  it('builds responses, chunks, SSE frames, and response ids', () => {
    const id = generateResponseId('codex')
    assert.match(id, /^codex-\d+-[a-z0-9]+$/)

    const resDefaultUsage = buildChatCompletionResponse({
      content: 'ok',
      id: 'id-1',
      model: 'm-1',
    })
    assert.equal(resDefaultUsage.object, 'chat.completion')
    assert.equal(resDefaultUsage.choices[0]?.message.content, 'ok')
    assert.deepEqual(resDefaultUsage.usage, {
      completion_tokens: 0,
      prompt_tokens: 0,
    })

    const resWithUsage = buildChatCompletionResponse({
      content: 'done',
      id: 'id-2',
      model: 'm-2',
      usage: { completion_tokens: 5, prompt_tokens: 10 },
    })
    assert.deepEqual(resWithUsage.usage, {
      completion_tokens: 5,
      prompt_tokens: 10,
    })

    const emptyChunk = buildChatCompletionChunk({
      finishReason: 'stop',
      id: 'c-1',
      model: 'm-1',
    })
    assert.deepEqual(emptyChunk.choices[0]?.delta, {})
    assert.equal(emptyChunk.choices[0]?.finish_reason, 'stop')

    const deltaChunk = buildChatCompletionChunk({
      content: 'hi',
      finishReason: null,
      id: 'c-2',
      model: 'm-1',
      role: 'assistant',
    })
    assert.deepEqual(deltaChunk.choices[0]?.delta, {
      content: 'hi',
      role: 'assistant',
    })
    assert.equal(
      toSseFrame(deltaChunk),
      `data: ${JSON.stringify(deltaChunk)}\n\n`,
    )
  })

  it('reads JSON bodies and handles empty, invalid, and errored streams', async () => {
    const validReq = new PassThrough()
    const validPromise = readJsonBody(validReq as unknown as IncomingMessage)
    validReq.write('{"a":')
    validReq.end('1}')
    assert.deepEqual(await validPromise, { a: 1 })

    const emptyReq = new PassThrough()
    const emptyPromise = readJsonBody(emptyReq as unknown as IncomingMessage)
    emptyReq.end('')
    assert.equal(await emptyPromise, undefined)

    const invalidReq = new PassThrough()
    const invalidPromise = readJsonBody(
      invalidReq as unknown as IncomingMessage,
    )
    invalidReq.end('{bad')
    assert.equal(await invalidPromise, undefined)

    const errorReq = new EventEmitter()
    const errorPromise = readJsonBody(errorReq as unknown as IncomingMessage)
    errorReq.emit('error', new Error('stream failed'))
    assert.equal(await errorPromise, undefined)
  })

  it('writes JSON, error, models, and health HTTP responses', () => {
    const jsonRes = createMockResponse()
    respondJson(jsonRes as unknown as ServerResponse, 201, { ok: true })
    assert.equal(jsonRes.statusCode, 201)
    assert.equal(jsonRes.headers['content-type'], 'application/json')
    assert.equal(jsonRes.body, '{"ok":true}')

    const errRes = createMockResponse()
    respondError(errRes as unknown as ServerResponse, 502, 'upstream failed')
    assert.equal(errRes.statusCode, 502)
    assert.deepEqual(JSON.parse(errRes.body), {
      error: { code: 502, message: 'upstream failed', type: 'internal_error' },
    })

    const modelsRes = createMockResponse()
    handleModelsRequest(modelsRes as unknown as ServerResponse, ['m1', 'm2'])
    assert.equal(modelsRes.statusCode, 200)
    assert.deepEqual(JSON.parse(modelsRes.body), {
      data: [
        { id: 'm1', object: 'model' },
        { id: 'm2', object: 'model' },
      ],
      object: 'list',
    })

    const defaultHealthRes = createMockResponse()
    handleHealthRequest(defaultHealthRes as unknown as ServerResponse)
    assert.equal(defaultHealthRes.statusCode, 200)
    assert.deepEqual(JSON.parse(defaultHealthRes.body), {
      authStatus: 'unknown',
      status: 'ok',
    })

    const customHealthRes = createMockResponse()
    handleHealthRequest(customHealthRes as unknown as ServerResponse, {
      authStatus: 'ok',
      model: 'claude-sonnet-4-5',
      status: 'degraded',
    })
    assert.deepEqual(JSON.parse(customHealthRes.body), {
      authStatus: 'ok',
      model: 'claude-sonnet-4-5',
      status: 'degraded',
    })
  })

  it('extracts firstLine and maps all spawnCli outcomes', async () => {
    assert.equal(firstLine('  \n  first line\n second line '), 'first line')
    assert.equal(firstLine('  single  '), 'single')

    mockState.managedClients.set('codex', '/managed/codex')
    const written: string[] = []
    mockState.spawnOutcome = {
      code: 0,
      stdin: {
        end() {},
        write(chunk: string) {
          written.push(chunk)
        },
      },
      stdout: 'hello out',
    }
    const okResult = await spawnCli('codex', ['--json'], 'prompt text', {
      env: { FOO: 'bar' },
      timeoutMs: 5000,
    })
    assert.deepEqual(okResult, { ok: true, stdout: 'hello out' })
    assert.deepEqual(written, ['prompt text'])
    assert.equal(mockState.spawnCalls[0]?.command, '/managed/codex')
    assert.equal(mockState.spawnCalls[0]?.options.timeout, 5000)
    const passedEnv = mockState.spawnCalls[0]?.options.env as Record<
      string,
      unknown
    >
    assert.equal(passedEnv['FOO'], 'bar')
    assert.equal(passedEnv['PATH'], undefined)

    mockState.spawnOutcome = {
      code: 0,
      stdin: null,
      stdout: Buffer.from('not-a-string'),
    }
    assert.deepEqual(await spawnCli('unmanaged', [], 'p'), {
      ok: true,
      stdout: '',
    })
    assert.equal(mockState.spawnCalls[1]?.command, 'unmanaged')
    assert.equal(mockState.spawnCalls[1]?.options.env, undefined)
    assert.equal(
      mockState.spawnCalls[1]?.options.timeout,
      DEFAULT_SPAWN_TIMEOUT_MS,
    )

    mockState.spawnOutcome = { code: 2, stderr: 'bad flag\ndetails' }
    assert.deepEqual(await spawnCli('codex', [], 'p'), {
      ok: false,
      reason: 'bad flag',
      status: 502,
    })

    mockState.spawnOutcome = { code: 3, stderr: '' }
    assert.deepEqual(await spawnCli('codex', [], 'p'), {
      ok: false,
      reason: 'CLI exited with code 3',
      status: 502,
    })

    mockState.spawnOutcome = {
      error: Object.assign(new Error('not found'), { code: 'ENOENT' }),
    }
    assert.deepEqual(await spawnCli('codex', [], 'p'), {
      ok: false,
      reason: 'CLI not runnable: ENOENT',
      status: 503,
    })

    mockState.spawnOutcome = {
      error: Object.assign(new Error('failed'), {
        code: 1,
        stderr: 'line1\nline2',
      }),
    }
    assert.deepEqual(await spawnCli('codex', [], 'p'), {
      ok: false,
      reason: 'line1',
      status: 502,
    })

    mockState.spawnOutcome = {
      error: Object.assign(new Error('failed'), {
        code: 1,
        stderr: Buffer.from('bytes'),
      }),
    }
    assert.deepEqual(await spawnCli('codex', [], 'p'), {
      ok: false,
      reason: '',
      status: 502,
    })

    mockState.spawnOutcome = { error: new Error('unexpected boom') }
    assert.deepEqual(await spawnCli('codex', [], 'p'), {
      ok: false,
      reason: 'unexpected boom',
      status: 500,
    })
  })

  it('handles loopback server requests, errors, start, and stop', async () => {
    let mode:
      | 'ok'
      | 'throw-before-headers'
      | 'throw-after-headers'
      | 'throw-after-end'
      | 'throw-after-destroyed' = 'ok'

    const server = createLoopbackServer(async (_req, res) => {
      if (mode === 'throw-before-headers') {
        throw new Error('boom before headers')
      }
      if (mode === 'throw-after-headers') {
        res.writeHead(200, { 'content-type': 'text/plain' })
        throw new Error('boom after headers')
      }
      if (mode === 'throw-after-end') {
        res.writeHead(200)
        res.end('done')
        throw new Error('boom after end')
      }
      if (mode === 'throw-after-destroyed') {
        ;(res as unknown as { destroyed: boolean }).destroyed = true
        throw new Error('boom after destroyed')
      }
      respondJson(res, 200, { ok: true })
    })

    assert.ok(mockState.lastRequestListener)

    const okRes = createMockResponse()
    mockState.lastRequestListener(
      {} as IncomingMessage,
      okRes as unknown as ServerResponse,
    )
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(okRes.statusCode, 200)
    assert.equal(okRes.body, '{"ok":true}')

    mode = 'throw-before-headers'
    const beforeHdrRes = createMockResponse()
    mockState.lastRequestListener(
      {} as IncomingMessage,
      beforeHdrRes as unknown as ServerResponse,
    )
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(beforeHdrRes.statusCode, 500)
    assert.deepEqual(JSON.parse(beforeHdrRes.body), {
      error: {
        code: 500,
        message: 'Internal server error',
        type: 'internal_error',
      },
    })

    mode = 'throw-after-headers'
    const afterHdrRes = createMockResponse()
    mockState.lastRequestListener(
      {} as IncomingMessage,
      afterHdrRes as unknown as ServerResponse,
    )
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(afterHdrRes.statusCode, 200)
    assert.equal(afterHdrRes.writableEnded, true)
    assert.equal(afterHdrRes.body, '')

    mode = 'throw-after-end'
    const afterEndRes = createMockResponse()
    mockState.lastRequestListener(
      {} as IncomingMessage,
      afterEndRes as unknown as ServerResponse,
    )
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(afterEndRes.statusCode, 200)
    assert.equal(afterEndRes.body, 'done')

    mode = 'throw-after-destroyed'
    const destroyedRes = createMockResponse()
    mockState.lastRequestListener(
      {} as IncomingMessage,
      destroyedRes as unknown as ServerResponse,
    )
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(destroyedRes.statusCode, 0)

    await startServer(server, 7777)
    await stopServer(server)

    const failingServer = new EventEmitter() as unknown as ReturnType<
      typeof createLoopbackServer
    >
    ;(failingServer as unknown as { listen: () => void }).listen = () => {
      queueMicrotask(() => failingServer.emit('error', new Error('EADDRINUSE')))
    }
    await assert.rejects(() => startServer(failingServer, 9999), /EADDRINUSE/)
  })

  it('probes health endpoints across 2xx, non-2xx, undefined status, error, and timeout', async t => {
    let behavior: 'ok' | 'unhealthy' | 'no-status' | 'error' | 'timeout' = 'ok'
    let lastUrl = ''
    let destroyed = false

    const origGetBuiltin = process.getBuiltinModule.bind(process)
    mock.method(process, 'getBuiltinModule', (id: string) => {
      if (id === 'node:http') {
        return {
          get(
            url: string,
            _opts: unknown,
            cb: (res: { resume: () => void; statusCode?: number }) => void,
          ) {
            lastUrl = url
            const req = new EventEmitter() as EventEmitter & {
              destroy: () => void
            }
            req.destroy = () => {
              destroyed = true
            }
            queueMicrotask(() => {
              if (behavior === 'ok') {
                cb({ resume() {}, statusCode: 200 })
              } else if (behavior === 'unhealthy') {
                cb({ resume() {}, statusCode: 503 })
              } else if (behavior === 'no-status') {
                cb({ resume() {} })
              } else if (behavior === 'error') {
                req.emit('error', new Error('ECONNREFUSED'))
              } else {
                req.emit('timeout')
              }
            })
            return req
          },
        }
      }
      return origGetBuiltin(id as never)
    })
    t.after(() => mock.restoreAll())

    assert.equal(await probeHealth(8081), true)
    assert.equal(lastUrl, 'http://127.0.0.1:8081/health')

    behavior = 'unhealthy'
    assert.equal(await probeHealth(8081), false)

    behavior = 'no-status'
    assert.equal(await probeHealth(8081), false)

    behavior = 'error'
    assert.equal(await probeHealth(8081), false)

    behavior = 'timeout'
    assert.equal(await probeHealth(8081), false)
    assert.equal(destroyed, true)
  })
})
