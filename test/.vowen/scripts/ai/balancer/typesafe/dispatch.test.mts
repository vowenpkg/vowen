import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { after, afterEach, beforeEach, describe, it, mock } from 'node:test'
import { pathToFileURL } from 'node:url'

import { JudgmentError } from '../../../../../../.vowen/scripts/ai/typed-judgment/errors.mts'
import { JUDGMENT_MODEL } from '../../../../../../.vowen/scripts/ai/typed-judgment/policy.mts'
import { closeVowenState } from '../../../../../../.vowen/scripts/state/db.mts'

import type {
  IncomingMessage,
  OutgoingHttpHeaders,
  ServerResponse,
} from 'node:http'
import type { JudgmentBudget } from '../../../../../../.vowen/scripts/ai/typed-judgment/budget.mts'
import type { UsageEntry } from '../../../../../../.vowen/scripts/ai/balancer/usage-ledger.mts'
import type { TypeSafeRoute } from '../../../../../../.vowen/scripts/ai/balancer/typesafe/dispatch.mts'

interface DispatchMockState {
  readCredential?: (name: string) => Promise<string | undefined>
  readLoopbackCapability?: () => Promise<string | undefined>
  recordedUsage: UsageEntry[]
}

const MOCK_KEY = Symbol.for('vowen.typesafe-dispatch.test.mocks')
const mockState: DispatchMockState = {
  recordedUsage: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/balancer/typesafe/dispatch.mts'),
).href
const PROVIDER_CREDENTIALS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/provider/credentials.mts'),
).href
const LOOPBACK_AUTH_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/balancer/loopback-auth.mts'),
).href
const USAGE_LEDGER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/balancer/usage-ledger.mts'),
).href

const MOCK_CREDENTIALS_URL = 'vowen-mock://typesafe-dispatch/credentials.mts'
const MOCK_LOOPBACK_URL = 'vowen-mock://typesafe-dispatch/loopback.mts'
const MOCK_LEDGER_URL = 'vowen-mock://typesafe-dispatch/ledger.mts'

const MOCK_SOURCES: Record<string, string> = {
  [MOCK_CREDENTIALS_URL]: `
const state = globalThis[Symbol.for('vowen.typesafe-dispatch.test.mocks')]
export async function readCredential(name) {
  return state.readCredential ? state.readCredential(name) : undefined
}
`,
  [MOCK_LOOPBACK_URL]: `
const state = globalThis[Symbol.for('vowen.typesafe-dispatch.test.mocks')]
export async function readTypeSafeLoopbackCapability() {
  return state.readLoopbackCapability ? state.readLoopbackCapability() : undefined
}
`,
  [MOCK_LEDGER_URL]: `
const state = globalThis[Symbol.for('vowen.typesafe-dispatch.test.mocks')]
export function recordUsage(entry) {
  state.recordedUsage.push(entry)
  return true
}
`,
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === PROVIDER_CREDENTIALS_URL) {
        return { ...resolved, shortCircuit: true, url: MOCK_CREDENTIALS_URL }
      }
      if (resolved.url === LOOPBACK_AUTH_URL) {
        return { ...resolved, shortCircuit: true, url: MOCK_LOOPBACK_URL }
      }
      if (resolved.url === USAGE_LEDGER_URL) {
        return { ...resolved, shortCircuit: true, url: MOCK_LEDGER_URL }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = MOCK_SOURCES[url]
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
})

const {
  authenticateTypeSafeRequest,
  createTypeSafeJudgmentTransport,
  dispatchTypeSafeRequest,
  readTypeSafeApiKey,
  relayTypeSafeRequest,
  serializeTypeSafeBody,
  shouldStopTypeSafeRequest,
  TYPESAFE_DEFAULT_MODEL,
  TypeSafeTimeoutError,
  withTypeSafeDeadline,
} =
  await import('../../../../../../.vowen/scripts/ai/balancer/typesafe/dispatch.mts')

const VALID_CAPABILITY = 'a'.repeat(64)
const VALID_API_KEY = 'ts-api-key-valid'
const DEFAULT_PORT = 7778

class FakeServerResponse extends EventEmitter {
  destroyed = false
  writableEnded = false
  statusCode = 200
  headers: OutgoingHttpHeaders = {}
  chunks: Buffer[] = []

  writeHead(status: number, headers?: OutgoingHttpHeaders): this {
    this.statusCode = status
    if (headers) {
      for (const [key, value] of Object.entries(headers)) {
        this.headers[key.toLowerCase()] = value
      }
    }
    return this
  }

  end(chunk?: string | Buffer): this {
    if (chunk !== undefined) {
      this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    this.writableEnded = true
    this.emit('finish')
    return this
  }

  destroy(): this {
    if (!this.destroyed) {
      this.destroyed = true
      this.emit('close')
    }
    return this
  }

  bodyText(): string {
    return Buffer.concat(this.chunks).toString('utf8')
  }

  bodyJson(): Record<string, unknown> {
    return JSON.parse(this.bodyText()) as Record<string, unknown>
  }
}

function makeResponse(): FakeServerResponse & ServerResponse {
  return new FakeServerResponse() as unknown as FakeServerResponse &
    ServerResponse
}

function makeRequest(
  options: {
    aborted?: boolean
    body?: Array<string | Buffer>
    complete?: boolean
    destroyed?: boolean
    headers?: IncomingMessage['headers']
    localPort?: number | undefined
    method?: string
    remoteAddress?: string | undefined
    streamError?: Error
    url?: string | undefined
  } = {},
): IncomingMessage {
  const body = options.body ?? []
  const readable = new Readable({
    read() {
      if (options.streamError) {
        this.destroy(options.streamError)
        return
      }
      for (const chunk of body) {
        this.push(chunk)
      }
      if (options.complete !== false) {
        ;(this as unknown as { complete: boolean }).complete = true
      }
      this.push(null)
    },
  }) as IncomingMessage & {
    vowen?: {
      localPort?: number | undefined
      remoteAddress?: string | undefined
    }
  }
  readable.method = options.method ?? 'POST'
  readable.url = 'url' in options ? options.url : '/typesafe/v1/systemone'
  readable.headers = options.headers ?? {
    authorization: `Bearer ${VALID_CAPABILITY}`,
    'content-type': 'application/json',
    host: `127.0.0.1:${DEFAULT_PORT}`,
  }
  readable.vowen = {
    localPort: 'localPort' in options ? options.localPort : DEFAULT_PORT,
    remoteAddress:
      'remoteAddress' in options ? options.remoteAddress : '127.0.0.1',
  }
  if (options.aborted) {
    Object.defineProperty(readable, 'aborted', { value: true })
  }
  if (options.destroyed) {
    Object.defineProperty(readable, 'destroyed', { value: true })
  }
  if (options.complete !== undefined) {
    Object.defineProperty(readable, 'complete', { value: options.complete })
  }
  return readable
}

function validJudgmentBody(extraState: Record<string, unknown> = {}): string {
  return JSON.stringify({
    model: JUDGMENT_MODEL,
    questions: {
      route_choice: {
        criteria: {
          deep: 'Deep analysis is required.',
          fast: 'A fast route is sufficient.',
        },
        instructions: 'Pick a route.',
        type: 'choice',
      },
    },
    state: {
      prompt_kind: 'question',
      ...extraState,
    },
  })
}

function makeJudgmentBudgetStub(
  overrides: {
    cooldownMs?: number | undefined
    onCommit?: (tokens: number) => void
    onCooldown?: (durationMs: number) => number
    onRelease?: () => void
    reserveError?: Error
    onReserve?: () => void
  } = {},
): JudgmentBudget {
  return {
    remainingCooldownMs: () => overrides.cooldownMs,
    reserve: () => {
      overrides.onReserve?.()
      if (overrides.reserveError) {
        throw overrides.reserveError
      }
      return {
        commit: (tokens: number) => {
          overrides.onCommit?.(tokens)
        },
        release: () => {
          overrides.onRelease?.()
        },
      }
    },
    startCooldown: (durationMs: number) =>
      overrides.onCooldown ? overrides.onCooldown(durationMs) : durationMs,
  } as unknown as JudgmentBudget
}

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'typesafe-dispatch-test-'))
const originalStateDir = process.env['VOWEN_STATE_DIR']

after(() => {
  closeVowenState()
  if (originalStateDir === undefined) {
    delete process.env['VOWEN_STATE_DIR']
  } else {
    process.env['VOWEN_STATE_DIR'] = originalStateDir
  }
  rmSync(tempRoot, { force: true, recursive: true })
})

describe('typesafe-dispatch', () => {
  let stateSeq = 0

  beforeEach(() => {
    stateSeq += 1
    closeVowenState()
    process.env['VOWEN_STATE_DIR'] = path.join(tempRoot, `state-${stateSeq}`)
    mockState.readCredential = undefined
    mockState.readLoopbackCapability = undefined
    mockState.recordedUsage = []
  })

  afterEach(() => {
    closeVowenState()
  })

  describe('withTypeSafeDeadline', () => {
    it('resolves when operation finishes before deadline', async () => {
      const controller = new AbortController()
      const value = await withTypeSafeDeadline(
        Promise.resolve('ok'),
        500,
        controller.signal,
      )
      assert.equal(value, 'ok')
    })

    it('rejects when operation rejects before deadline', async () => {
      await assert.rejects(
        () => withTypeSafeDeadline(Promise.reject(new Error('boom')), 500),
        { message: 'boom' },
      )
    })

    it('rejects immediately when signal is already aborted with or without reason', async () => {
      const customReason = new Error('pre-aborted')
      await assert.rejects(
        () =>
          withTypeSafeDeadline(Promise.resolve('never'), 500, {
            aborted: true,
            reason: customReason,
          } as AbortSignal),
        error => error === customReason,
      )

      await assert.rejects(
        () =>
          withTypeSafeDeadline(Promise.resolve('never'), 500, {
            aborted: true,
            reason: undefined,
          } as AbortSignal),
        error => error instanceof DOMException && error.name === 'AbortError',
      )
    })

    it('rejects with TypeSafeTimeoutError when deadline expires and ignores late settlement', async () => {
      let resolveLate!: (value: string) => void
      const late = new Promise<string>(resolve => {
        resolveLate = resolve
      })
      await assert.rejects(
        () => withTypeSafeDeadline(late, 5),
        error => error instanceof TypeSafeTimeoutError,
      )
      resolveLate('too-late')
      await Promise.resolve()
    })

    it('rejects when signal aborts while pending (with and without reason) and ignores late rejection', async () => {
      let rejectLate!: (error: Error) => void
      const pending = new Promise<string>((_resolve, reject) => {
        rejectLate = reject
      })
      const listeners = new Set<() => void>()
      const fakeSignal = {
        aborted: false,
        addEventListener: (_event: string, listener: () => void) => {
          listeners.add(listener)
        },
        reason: undefined as unknown,
        removeEventListener: (_event: string, listener: () => void) => {
          listeners.delete(listener)
        },
      }
      const promise = withTypeSafeDeadline(
        pending,
        500,
        fakeSignal as unknown as AbortSignal,
      )
      fakeSignal.aborted = true
      for (const listener of listeners) {
        listener()
      }
      await assert.rejects(
        () => promise,
        error => error instanceof DOMException && error.name === 'AbortError',
      )
      rejectLate(new Error('late-error'))
      await Promise.resolve()

      const controller = new AbortController()
      const abortReason = new Error('cancelled')
      const pending2 = new Promise<string>(() => {})
      const promise2 = withTypeSafeDeadline(pending2, 500, controller.signal)
      controller.abort(abortReason)
      await assert.rejects(
        () => promise2,
        error => error === abortReason,
      )
    })
  })

  describe('createTypeSafeJudgmentTransport', () => {
    it('throws unconfigured JudgmentError when api key is invalid', async () => {
      mockState.readCredential = async () => ''
      const transport = createTypeSafeJudgmentTransport()
      await assert.rejects(
        () =>
          transport({
            body: '{}',
            profile: 'routing-v1',
            provenance: 'routing',
            revision: 'r1',
            signal: new AbortController().signal,
          }),
        error =>
          error instanceof JudgmentError &&
          error.code === 'unconfigured' &&
          error.dispatchStarted === false,
      )
    })

    it('uses global fetch and default recordUsage on success and records valid usage', async t => {
      mockState.readCredential = async name => {
        assert.equal(name, 'typesafeApiKey')
        return VALID_API_KEY
      }
      const payload = JSON.stringify({
        answers: { route_choice: 'fast' },
        usage: { input_tokens: 12, output_tokens: 4 },
      })
      let seenUrl = ''
      let seenInit: RequestInit | undefined
      const fetchMock = mock.method(
        globalThis,
        'fetch',
        async (input: string | URL | Request, init?: RequestInit) => {
          seenUrl = String(input)
          seenInit = init
          return new Response(payload, {
            headers: {
              'content-type': 'application/json',
              'x-request-id': 'req_1',
            },
            status: 200,
          })
        },
      )
      t.after(() => fetchMock.mock.restore())

      const transport = createTypeSafeJudgmentTransport()
      const result = await transport({
        body: '{"state":{}}',
        profile: 'routing-v1',
        provenance: 'routing',
        revision: 'r1',
        signal: new AbortController().signal,
      })

      assert.equal(seenUrl, 'https://api.typesafe.ai/v1/systemone')
      assert.equal(seenInit?.method, 'POST')
      assert.equal(result.status, 200)
      assert.equal(result.body.toString('utf8'), payload)
      assert.equal(result.headers.get('x-request-id'), 'req_1')
      assert.equal(mockState.recordedUsage.length, 1)
      assert.equal(mockState.recordedUsage[0]?.inputTokens, 12)
      assert.equal(mockState.recordedUsage[0]?.outputTokens, 4)
      assert.equal(mockState.recordedUsage[0]?.wireModel, JUDGMENT_MODEL)
    })

    it('cancels error response body (with and without body stream) and ignores invalid usage shapes', async () => {
      let cancelled = false
      const fakeErrorResponse = {
        body: {
          cancel: async () => {
            cancelled = true
          },
        },
        headers: new Headers(),
        ok: false,
        status: 503,
      } as unknown as Response

      const customRecorded: UsageEntry[] = []
      const transport = createTypeSafeJudgmentTransport({
        fetch: async () => fakeErrorResponse,
        readApiKey: async () => VALID_API_KEY,
        recordJudgmentUsage: entry => customRecorded.push(entry),
      })
      const errRes = await transport({
        body: '{}',
        profile: 'routing-v1',
        provenance: 'routing',
        revision: 'r1',
        signal: new AbortController().signal,
      })
      assert.equal(cancelled, true)
      assert.equal(errRes.status, 503)
      assert.equal(errRes.body.length, 0)
      assert.equal(customRecorded.length, 0)

      const nullBodyTransport = createTypeSafeJudgmentTransport({
        fetch: async () => new Response(null, { status: 500 }),
        readApiKey: async () => VALID_API_KEY,
        recordJudgmentUsage: entry => customRecorded.push(entry),
      })
      const nullErr = await nullBodyTransport({
        body: '{}',
        profile: 'routing-v1',
        provenance: 'routing',
        revision: 'r1',
        signal: new AbortController().signal,
      })
      assert.equal(nullErr.status, 500)
      assert.equal(nullErr.body.length, 0)

      const weirdBodies = [
        '[]',
        'null',
        '{}',
        JSON.stringify({ usage: null }),
        JSON.stringify({ usage: [] }),
        JSON.stringify({ usage: { input_tokens: -1, output_tokens: 1 } }),
        JSON.stringify({
          usage: { input_tokens: Number.MAX_SAFE_INTEGER, output_tokens: 1 },
        }),
      ]
      for (const bodyText of weirdBodies) {
        const t2 = createTypeSafeJudgmentTransport({
          fetch: async () =>
            new Response(bodyText, {
              headers: { 'content-type': 'application/json' },
              status: 200,
            }),
          readApiKey: async () => VALID_API_KEY,
          recordJudgmentUsage: entry => customRecorded.push(entry),
        })
        await t2({
          body: '{}',
          profile: 'routing-v1',
          provenance: 'routing',
          revision: 'r1',
          signal: new AbortController().signal,
        })
      }
      assert.equal(customRecorded.length, 0)
    })
  })

  describe('authenticateTypeSafeRequest', () => {
    it('uses default loopback capability reader and rejects missing/mismatched bearer with 401', async () => {
      mockState.readLoopbackCapability = async () => VALID_CAPABILITY
      const req = makeRequest({
        headers: {
          authorization: 'Bearer wrong-token',
          host: `127.0.0.1:${DEFAULT_PORT}`,
        },
      })
      const res = makeResponse()
      const ok = await authenticateTypeSafeRequest(
        req,
        res,
        new AbortController().signal,
        {},
      )
      assert.equal(ok, false)
      assert.equal(res.statusCode, 401)
      assert.equal(res.headers['www-authenticate'], 'Bearer')
    })

    it('returns 503 on credential error, 504 on timeout, and skips writing if aborted', async () => {
      const req = makeRequest()

      const res503 = makeResponse()
      assert.equal(
        await authenticateTypeSafeRequest(
          req,
          res503,
          new AbortController().signal,
          {
            readClientCapability: async () => {
              throw new Error('keychain down')
            },
          },
        ),
        false,
      )
      assert.equal(res503.statusCode, 503)

      const res504 = makeResponse()
      assert.equal(
        await authenticateTypeSafeRequest(
          req,
          res504,
          new AbortController().signal,
          {
            credentialTimeoutMs: 5,
            readClientCapability: () => new Promise(() => {}),
          },
        ),
        false,
      )
      assert.equal(res504.statusCode, 504)

      const controller = new AbortController()
      const resAborted = makeResponse()
      assert.equal(
        await authenticateTypeSafeRequest(req, resAborted, controller.signal, {
          readClientCapability: async () => {
            await Promise.resolve()
            controller.abort()
            throw new Error('late failure')
          },
        }),
        false,
      )
      assert.equal(resAborted.writableEnded, false)
    })

    it('returns true when capability matches', async () => {
      const req = makeRequest()
      const res = makeResponse()
      const ok = await authenticateTypeSafeRequest(
        req,
        res,
        new AbortController().signal,
        { readClientCapability: async () => VALID_CAPABILITY },
      )
      assert.equal(ok, true)
      assert.equal(res.writableEnded, false)
    })
  })

  describe('serializeTypeSafeBody', () => {
    it('returns undefined for GET routes and serializes valid POST bodies with default model', async () => {
      const getRoute: TypeSafeRoute = {
        method: 'GET',
        upstreamPath: '/v1/models',
      }
      assert.equal(
        await serializeTypeSafeBody(
          makeRequest({ method: 'GET' }),
          makeResponse(),
          getRoute,
          1024,
          new AbortController().signal,
        ),
        undefined,
      )

      const postRoute: TypeSafeRoute = {
        method: 'POST',
        upstreamPath: '/v1/systemone',
      }
      const serialized = await serializeTypeSafeBody(
        makeRequest({
          body: [JSON.stringify({ questions: { q1: 'ok?' }, state: { a: 1 } })],
        }),
        makeResponse(),
        postRoute,
        1024,
        new AbortController().signal,
      )
      assert.equal(
        serialized,
        JSON.stringify({
          questions: { q1: 'ok?' },
          state: { a: 1 },
          model: TYPESAFE_DEFAULT_MODEL,
        }),
      )
    })

    it('handles TypeSafeInputError, generic stream error, and aborted signal', async () => {
      const postRoute: TypeSafeRoute = {
        method: 'POST',
        upstreamPath: '/v1/systemone',
      }

      const res400 = makeResponse()
      assert.equal(
        await serializeTypeSafeBody(
          makeRequest({ body: ['{not-json'] }),
          res400,
          postRoute,
          1024,
          new AbortController().signal,
        ),
        undefined,
      )
      assert.equal(res400.statusCode, 400)
      assert.match(
        String(
          (res400.bodyJson()['error'] as Record<string, unknown>)['message'],
        ),
        /request body is not valid JSON/,
      )

      const resStream = makeResponse()
      assert.equal(
        await serializeTypeSafeBody(
          makeRequest({ streamError: new Error('socket reset') }),
          resStream,
          postRoute,
          1024,
          new AbortController().signal,
        ),
        undefined,
      )
      assert.equal(resStream.statusCode, 400)
      assert.match(
        String(
          (resStream.bodyJson()['error'] as Record<string, unknown>)['message'],
        ),
        /request body failed/,
      )

      const controller = new AbortController()
      controller.abort()
      const resAborted = makeResponse()
      assert.equal(
        await serializeTypeSafeBody(
          makeRequest({ body: ['{bad'] }),
          resAborted,
          postRoute,
          1024,
          controller.signal,
        ),
        undefined,
      )
      assert.equal(resAborted.writableEnded, false)
    })
  })

  describe('readTypeSafeApiKey', () => {
    it('falls back to readCredential and handles valid, invalid, timeout, error, and aborted paths', async () => {
      mockState.readCredential = async () => VALID_API_KEY
      const resValid = makeResponse()
      assert.equal(
        await readTypeSafeApiKey(resValid, new AbortController().signal, {}),
        VALID_API_KEY,
      )

      const resInvalid = makeResponse()
      assert.equal(
        await readTypeSafeApiKey(resInvalid, new AbortController().signal, {
          readApiKey: async () => '\n',
        }),
        undefined,
      )
      assert.equal(resInvalid.statusCode, 401)

      const resErr = makeResponse()
      assert.equal(
        await readTypeSafeApiKey(resErr, new AbortController().signal, {
          readApiKey: async () => {
            throw new Error('store unreadable')
          },
        }),
        undefined,
      )
      assert.equal(resErr.statusCode, 502)

      const resTimeout = makeResponse()
      assert.equal(
        await readTypeSafeApiKey(resTimeout, new AbortController().signal, {
          credentialTimeoutMs: 5,
          readApiKey: () => new Promise(() => {}),
        }),
        undefined,
      )
      assert.equal(resTimeout.statusCode, 504)

      const controller = new AbortController()
      const resAborted = makeResponse()
      assert.equal(
        await readTypeSafeApiKey(resAborted, controller.signal, {
          readApiKey: async () => {
            await Promise.resolve()
            controller.abort()
            throw new Error('aborted')
          },
        }),
        undefined,
      )
      assert.equal(resAborted.writableEnded, false)
    })
  })

  describe('relayTypeSafeRequest', () => {
    const baseRoute: TypeSafeRoute = {
      method: 'POST',
      upstreamPath: '/v1/systemone',
    }

    it('uses global fetch and default judgmentBudget for GET and POST success with sanitized x-request-id', async t => {
      const seenMethods: Array<string | undefined> = []
      const fetchMock = mock.method(
        globalThis,
        'fetch',
        async (_url: string | URL | Request, init?: RequestInit) => {
          seenMethods.push(init?.method)
          return new Response(JSON.stringify({ ok: true }), {
            headers: {
              'content-type': 'Application/JSON; charset=utf-8',
              'x-request-id':
                init?.method === 'GET' ? 'req-get_1' : 'invalid request id',
            },
            status: 200,
          })
        },
      )
      t.after(() => fetchMock.mock.restore())

      const getRes = makeResponse()
      await relayTypeSafeRequest(
        getRes,
        { method: 'GET', upstreamPath: '/v1/models' },
        undefined,
        VALID_API_KEY,
        new AbortController(),
        {},
      )
      assert.equal(getRes.statusCode, 200)
      assert.equal(getRes.headers['x-request-id'], 'req-get_1')
      assert.deepEqual(getRes.bodyJson(), { ok: true })

      const postRes = makeResponse()
      await relayTypeSafeRequest(
        postRes,
        baseRoute,
        '{}',
        VALID_API_KEY,
        new AbortController(),
        {},
      )
      assert.equal(postRes.statusCode, 200)
      assert.equal(postRes.headers['x-request-id'], undefined)
      assert.deepEqual(seenMethods, ['GET', 'POST'])
    })

    it('commits estimate on fetch failure and sends 502, 504 on timeout, or skips when aborted', async () => {
      const committed: number[] = []
      const budget = makeJudgmentBudgetStub({
        onCommit: tokens => committed.push(tokens),
      })
      const admission = { estimate: 42, lease: budget.reserve(42) }

      const res502 = makeResponse()
      await relayTypeSafeRequest(
        res502,
        baseRoute,
        '{}',
        VALID_API_KEY,
        new AbortController(),
        {
          admission,
          fetch: async () => {
            throw new Error('network down')
          },
        },
      )
      assert.equal(res502.statusCode, 502)
      assert.deepEqual(committed, [42])

      const timeoutController = new AbortController()
      const res504 = makeResponse()
      await relayTypeSafeRequest(
        res504,
        baseRoute,
        '{}',
        VALID_API_KEY,
        timeoutController,
        {
          fetch: () => new Promise(() => {}),
          timeoutMs: 5,
        },
      )
      assert.equal(res504.statusCode, 504)
      assert.equal(timeoutController.signal.aborted, true)
      assert.ok(timeoutController.signal.reason instanceof TypeSafeTimeoutError)

      const abortedController = new AbortController()
      abortedController.abort()
      const resAborted = makeResponse()
      await relayTypeSafeRequest(
        resAborted,
        baseRoute,
        '{}',
        VALID_API_KEY,
        abortedController,
        {
          fetch: async () => new Response('{}'),
        },
      )
      assert.equal(resAborted.writableEnded, false)
    })

    it('handles non-ok upstream responses with cooldown and retry-after headers', async () => {
      const committed: number[] = []
      const budget = makeJudgmentBudgetStub({
        onCommit: tokens => committed.push(tokens),
        onCooldown: ms => ms,
      })
      const admission = { estimate: 15, lease: budget.reserve(15) }

      const res429 = makeResponse()
      await relayTypeSafeRequest(
        res429,
        baseRoute,
        '{}',
        VALID_API_KEY,
        new AbortController(),
        {
          admission,
          fetch: async () =>
            new Response('rate limited', {
              headers: { 'retry-after': '2' },
              status: 429,
            }),
          judgmentBudget: budget,
        },
      )
      assert.equal(res429.statusCode, 429)
      assert.equal(res429.headers['retry-after'], '2')
      assert.deepEqual(committed, [15])

      const res500 = makeResponse()
      await relayTypeSafeRequest(
        res500,
        baseRoute,
        '{}',
        VALID_API_KEY,
        new AbortController(),
        {
          fetch: async () => new Response(null, { status: 500 }),
          judgmentBudget: budget,
        },
      )
      assert.equal(res500.statusCode, 500)
      assert.equal(res500.headers['retry-after'], undefined)
    })

    it('rejects non-JSON content-type, invalid JSON payload, and skips closed responses', async () => {
      const resNonJson = makeResponse()
      await relayTypeSafeRequest(
        resNonJson,
        baseRoute,
        '{}',
        VALID_API_KEY,
        new AbortController(),
        {
          fetch: async () =>
            new Response('hello', {
              headers: { 'content-type': 'text/plain' },
              status: 200,
            }),
        },
      )
      assert.equal(resNonJson.statusCode, 502)

      const resMissingCt = makeResponse()
      await relayTypeSafeRequest(
        resMissingCt,
        baseRoute,
        '{}',
        VALID_API_KEY,
        new AbortController(),
        {
          fetch: async () => new Response('{}', { status: 200 }),
        },
      )
      assert.equal(resMissingCt.statusCode, 502)

      const resBadJson = makeResponse()
      await relayTypeSafeRequest(
        resBadJson,
        baseRoute,
        '{}',
        VALID_API_KEY,
        new AbortController(),
        {
          fetch: async () =>
            new Response('{bad', {
              headers: { 'content-type': 'application/json' },
              status: 200,
            }),
        },
      )
      assert.equal(resBadJson.statusCode, 502)

      const resClosed = makeResponse()
      resClosed.end('already')
      await relayTypeSafeRequest(
        resClosed,
        baseRoute,
        '{}',
        VALID_API_KEY,
        new AbortController(),
        {
          fetch: async () =>
            new Response('{"ok":true}', {
              headers: { 'content-type': 'application/json' },
              status: 200,
            }),
        },
      )
      assert.equal(resClosed.bodyText(), 'already')
    })

    it('reconciles admission tokens and records judgment usage only for judgment routes', async () => {
      const committed: number[] = []
      const budget = makeJudgmentBudgetStub({
        onCommit: tokens => committed.push(tokens),
      })
      const admissionWithUsage = { estimate: 99, lease: budget.reserve(99) }
      const recorded: UsageEntry[] = []

      const resJudgment = makeResponse()
      await relayTypeSafeRequest(
        resJudgment,
        {
          judgmentProfile: 'routing-v1',
          judgmentProvenance: 'routing',
          method: 'POST',
          upstreamPath: '/v1/systemone',
        },
        '{}',
        VALID_API_KEY,
        new AbortController(),
        {
          admission: admissionWithUsage,
          fetch: async () =>
            new Response(
              JSON.stringify({
                answers: { route_choice: 'fast' },
                usage: { input_tokens: 7, output_tokens: 3 },
              }),
              {
                headers: { 'content-type': 'application/json' },
                status: 200,
              },
            ),
          recordJudgmentUsage: entry => recorded.push(entry),
        },
      )
      assert.equal(resJudgment.statusCode, 200)
      assert.deepEqual(committed, [10])
      assert.equal(recorded.length, 1)

      const admissionWithoutUsage = { estimate: 55, lease: budget.reserve(55) }
      const resFallback = makeResponse()
      await relayTypeSafeRequest(
        resFallback,
        baseRoute,
        '{}',
        VALID_API_KEY,
        new AbortController(),
        {
          admission: admissionWithoutUsage,
          fetch: async () =>
            new Response(JSON.stringify({ ok: true }), {
              headers: { 'content-type': 'application/json' },
              status: 200,
            }),
          recordJudgmentUsage: entry => recorded.push(entry),
        },
      )
      assert.equal(resFallback.statusCode, 200)
      assert.deepEqual(committed, [10, 55])
      assert.equal(recorded.length, 1)
    })
  })

  describe('shouldStopTypeSafeRequest', () => {
    it('detects aborted controller or disconnected request/response', () => {
      const req = makeRequest()
      const res = makeResponse()
      const controller = new AbortController()
      assert.equal(shouldStopTypeSafeRequest(req, res, controller), false)

      controller.abort()
      assert.equal(shouldStopTypeSafeRequest(req, res, controller), true)

      const resEnded = makeResponse()
      resEnded.end()
      assert.equal(
        shouldStopTypeSafeRequest(req, resEnded, new AbortController()),
        true,
      )
    })
  })

  describe('dispatchTypeSafeRequest', () => {
    it('returns false for non-typesafe paths and undefined url', async () => {
      assert.equal(
        await dispatchTypeSafeRequest(
          makeRequest({ url: '/v1/messages' }),
          makeResponse(),
        ),
        false,
      )
      assert.equal(
        await dispatchTypeSafeRequest(
          makeRequest({ url: undefined }),
          makeResponse(),
        ),
        false,
      )
      assert.equal(
        await dispatchTypeSafeRequest(
          makeRequest({ url: '/typesafe-extra' }),
          makeResponse(),
        ),
        false,
      )
    })

    it('handles already disconnected requests and boundary/auth/route rejections', async () => {
      const disconnectedRes = makeResponse()
      disconnectedRes.end('closed')
      assert.equal(
        await dispatchTypeSafeRequest(
          makeRequest({ url: '/typesafe' }),
          disconnectedRes,
        ),
        true,
      )

      const nonLoopbackRes = makeResponse()
      assert.equal(
        await dispatchTypeSafeRequest(
          makeRequest({ remoteAddress: '10.0.0.5' }),
          nonLoopbackRes,
        ),
        true,
      )
      assert.equal(nonLoopbackRes.statusCode, 403)

      const unauthRes = makeResponse()
      assert.equal(
        await dispatchTypeSafeRequest(
          makeRequest({ headers: { host: `127.0.0.1:${DEFAULT_PORT}` } }),
          unauthRes,
          { readClientCapability: async () => VALID_CAPABILITY },
        ),
        true,
      )
      assert.equal(unauthRes.statusCode, 401)

      const notFoundRes = makeResponse()
      assert.equal(
        await dispatchTypeSafeRequest(
          makeRequest({ url: '/typesafe' }),
          notFoundRes,
          { readClientCapability: async () => VALID_CAPABILITY },
        ),
        true,
      )
      assert.equal(notFoundRes.statusCode, 404)
    })

    it('stops after route resolution, after body serialization, and on abort events', async () => {
      const resAfterRoute = makeResponse()
      assert.equal(
        await dispatchTypeSafeRequest(makeRequest(), resAfterRoute, {
          readClientCapability: async () => {
            resAfterRoute.destroy()
            return VALID_CAPABILITY
          },
        }),
        true,
      )
      assert.equal(resAfterRoute.destroyed, true)

      const reqAfterBody = makeRequest({
        body: [JSON.stringify({ questions: { q1: 'ok?' }, state: { a: 1 } })],
      })
      const resAfterBody = makeResponse()
      assert.equal(
        await dispatchTypeSafeRequest(reqAfterBody, resAfterBody, {
          readClientCapability: async () => VALID_CAPABILITY,
          readApiKey: async () => VALID_API_KEY,
          fetch: async () => new Response('{}'),
        }),
        true,
      )
      assert.equal(resAfterBody.statusCode, 502)

      const reqAbortedMidStream = makeRequest({ body: ['{bad'] })
      const resAbortedMidStream = makeResponse()
      assert.equal(
        await dispatchTypeSafeRequest(
          reqAbortedMidStream,
          resAbortedMidStream,
          {
            readClientCapability: async () => VALID_CAPABILITY,
          },
        ),
        true,
      )
      assert.equal(resAbortedMidStream.statusCode, 400)

      const reqEmitAbort = makeRequest({
        body: [JSON.stringify({ questions: { q1: 'ok?' }, state: { a: 1 } })],
      })
      const resEmitAbort = makeResponse()
      assert.equal(
        await dispatchTypeSafeRequest(reqEmitAbort, resEmitAbort, {
          readClientCapability: async () => {
            reqEmitAbort.emit('aborted')
            return VALID_CAPABILITY
          },
        }),
        true,
      )
      assert.equal(resEmitAbort.writableEnded, false)
    })

    it('handles judgment admission rejections, non-JudgmentError throws, and lease releases on stop/missing key', async () => {
      const judgmentHeaders = {
        authorization: `Bearer ${VALID_CAPABILITY}`,
        'content-type': 'application/json',
        host: `127.0.0.1:${DEFAULT_PORT}`,
        'x-vowen-judgment-provenance': 'routing',
        'x-vowen-judgment-revision': 'rev_1',
      }

      const invalidRes = makeResponse()
      assert.equal(
        await dispatchTypeSafeRequest(
          makeRequest({
            body: [validJudgmentBody()],
            headers: judgmentHeaders,
            url: '/typesafe/v1/judgments/routing-v1',
          }),
          invalidRes,
          {
            judgmentBudget: makeJudgmentBudgetStub({
              reserveError: new JudgmentError('invalid_request'),
            }),
            readClientCapability: async () => VALID_CAPABILITY,
          },
        ),
        true,
      )
      assert.equal(invalidRes.statusCode, 422)
      assert.equal(invalidRes.headers['retry-after'], undefined)

      const cooldownRes = makeResponse()
      assert.equal(
        await dispatchTypeSafeRequest(
          makeRequest({
            body: [validJudgmentBody()],
            headers: judgmentHeaders,
            url: '/typesafe/v1/judgments/routing-v1',
          }),
          cooldownRes,
          {
            judgmentBudget: makeJudgmentBudgetStub({ cooldownMs: 1200 }),
            readClientCapability: async () => VALID_CAPABILITY,
          },
        ),
        true,
      )
      assert.equal(cooldownRes.statusCode, 429)
      assert.equal(cooldownRes.headers['retry-after'], '2')

      const exhaustedRes = makeResponse()
      assert.equal(
        await dispatchTypeSafeRequest(
          makeRequest({
            body: [validJudgmentBody()],
            headers: judgmentHeaders,
            url: '/typesafe/v1/judgments/routing-v1',
          }),
          exhaustedRes,
          {
            judgmentBudget: makeJudgmentBudgetStub({
              reserveError: new JudgmentError('budget_exhausted'),
            }),
            readClientCapability: async () => VALID_CAPABILITY,
          },
        ),
        true,
      )
      assert.equal(exhaustedRes.statusCode, 429)
      assert.equal(exhaustedRes.headers['retry-after'], undefined)

      await assert.rejects(
        () =>
          dispatchTypeSafeRequest(
            makeRequest({
              body: [validJudgmentBody()],
              headers: judgmentHeaders,
              url: '/typesafe/v1/judgments/routing-v1',
            }),
            makeResponse(),
            {
              judgmentBudget: makeJudgmentBudgetStub({
                reserveError: new Error('sqlite corrupt'),
              }),
              readClientCapability: async () => VALID_CAPABILITY,
            },
          ),
        { message: 'sqlite corrupt' },
      )

      let releasedOnStopAfterAdmission = 0
      const stopRes = makeResponse()
      assert.equal(
        await dispatchTypeSafeRequest(
          makeRequest({
            body: [validJudgmentBody()],
            headers: judgmentHeaders,
            url: '/typesafe/v1/judgments/routing-v1',
          }),
          stopRes,
          {
            judgmentBudget: makeJudgmentBudgetStub({
              onRelease: () => {
                releasedOnStopAfterAdmission += 1
              },
              onReserve: () => {
                stopRes.destroy()
              },
            }),
            readClientCapability: async () => VALID_CAPABILITY,
          },
        ),
        true,
      )
      assert.equal(releasedOnStopAfterAdmission, 1)

      let releasedOnMissingKey = 0
      const missingKeyRes = makeResponse()
      assert.equal(
        await dispatchTypeSafeRequest(
          makeRequest({
            body: [validJudgmentBody()],
            headers: judgmentHeaders,
            url: '/typesafe/v1/judgments/routing-v1',
          }),
          missingKeyRes,
          {
            judgmentBudget: makeJudgmentBudgetStub({
              onRelease: () => {
                releasedOnMissingKey += 1
              },
            }),
            readApiKey: async () => undefined,
            readClientCapability: async () => VALID_CAPABILITY,
          },
        ),
        true,
      )
      assert.equal(missingKeyRes.statusCode, 401)
      assert.equal(releasedOnMissingKey, 1)

      let releasedOnDisconnectDuringKeyRead = 0
      const disconnectKeyRes = makeResponse()
      assert.equal(
        await dispatchTypeSafeRequest(
          makeRequest({
            body: [validJudgmentBody()],
            headers: judgmentHeaders,
            url: '/typesafe/v1/judgments/routing-v1',
          }),
          disconnectKeyRes,
          {
            judgmentBudget: makeJudgmentBudgetStub({
              onRelease: () => {
                releasedOnDisconnectDuringKeyRead += 1
              },
            }),
            readApiKey: async () => {
              disconnectKeyRes.destroy()
              return VALID_API_KEY
            },
            readClientCapability: async () => VALID_CAPABILITY,
          },
        ),
        true,
      )
      assert.equal(releasedOnDisconnectDuringKeyRead, 1)
    })

    it('relays end-to-end judgment request and cleans up listeners', async () => {
      const recorded: UsageEntry[] = []
      const req = makeRequest({
        body: [validJudgmentBody()],
        headers: {
          authorization: `Bearer ${VALID_CAPABILITY}`,
          'content-type': 'application/json',
          host: `127.0.0.1:${DEFAULT_PORT}`,
          'x-vowen-judgment-provenance': 'routing',
          'x-vowen-judgment-revision': 'rev_1',
        },
        url: '/typesafe/v1/judgments/routing-v1',
      })
      const res = makeResponse()
      const upstreamPayload = JSON.stringify({
        answers: { route_choice: 'fast' },
        usage: { input_tokens: 15, output_tokens: 5 },
      })

      const handled = await dispatchTypeSafeRequest(req, res, {
        fetch: async () =>
          new Response(upstreamPayload, {
            headers: {
              'content-type': 'application/json',
              'x-request-id': 'req_ok',
            },
            status: 200,
          }),
        readApiKey: async () => VALID_API_KEY,
        readClientCapability: async () => VALID_CAPABILITY,
        recordJudgmentUsage: entry => recorded.push(entry),
      })

      assert.equal(handled, true)
      assert.equal(res.statusCode, 200)
      assert.equal(res.headers['x-request-id'], 'req_ok')
      assert.equal(res.bodyText(), upstreamPayload)
      assert.equal(recorded.length, 1)
      assert.equal(recorded[0]?.inputTokens, 15)
      assert.equal(recorded[0]?.outputTokens, 5)
      assert.equal(req.listenerCount('aborted'), 0)
      assert.equal(res.listenerCount('close'), 0)
    })
  })
})
