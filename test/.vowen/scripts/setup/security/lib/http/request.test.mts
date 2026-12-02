import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { PassThrough } from 'node:stream'
import test from 'node:test'

import type { HttpRequestOptions } from '../../../../../../../packages/pasta/src/http-request/request-types.mts'
import type { HttpResponse } from '../../../../../../../packages/pasta/src/http-request/response-types.mts'

interface AttemptCall {
  options: HttpRequestOptions
  url: string
}

interface MockState {
  attemptImpl: (
    url: string,
    options: HttpRequestOptions,
  ) => Promise<HttpResponse>
  calls: AttemptCall[]
  delays: number[]
}

const REQUEST_URL = new URL(
  '../../../../../../../.vowen/scripts/setup/security/lib/http/request.mts',
  import.meta.url,
).href

const ATTEMPT_MOCK_URL = new URL(
  'request.test.mts?vowen-setup-request-attempt-mock',
  import.meta.url,
).href
const TIMERS_MOCK_URL = new URL(
  'request.test.mts?vowen-setup-timers-mock',
  import.meta.url,
).href
const MOCK_KEY = Symbol.for('vowen.setup.httpRequest.request.test.mockState')

function makeResponse(overrides: Partial<HttpResponse> = {}): HttpResponse {
  const body = overrides.body ?? Buffer.from('ok', 'utf8')
  return {
    arrayBuffer: () =>
      body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    body,
    headers: {},
    json<T = unknown>(): T {
      return JSON.parse(body.toString('utf8')) as T
    },
    ok: true,
    status: 200,
    statusText: 'OK',
    text: () => body.toString('utf8'),
    ...overrides,
  }
}

const mockState: MockState = {
  attemptImpl: async () => makeResponse(),
  calls: [],
  delays: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

registerHooks({
  load(url, context, nextLoad) {
    if (url === ATTEMPT_MOCK_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.setup.httpRequest.request.test.mockState')]
export async function httpRequestAttempt(url, options) {
  state.calls.push({ url, options })
  return await state.attemptImpl(url, options)
}
`,
      }
    }
    if (url === TIMERS_MOCK_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.setup.httpRequest.request.test.mockState')]
export function getNodeTimersPromises() {
  return {
    async setTimeout(ms) {
      state.delays.push(ms)
    },
  }
}
`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === REQUEST_URL) {
      if (specifier === './request-attempt.mts') {
        return {
          shortCircuit: true,
          url: ATTEMPT_MOCK_URL,
        }
      }
      if (specifier.endsWith('/packages/pasta/src/node/timers/promises.mts')) {
        return {
          shortCircuit: true,
          url: TIMERS_MOCK_URL,
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { httpRequest, httpRequestAttempt, readIncomingResponse } =
  await import('../../../../../../../.vowen/scripts/setup/security/lib/http/request.mts')
const { HttpResponseError } =
  await import('../../../../../../../packages/pasta/src/http-request/response-types.mts')

function resetMock(
  attemptImpl: MockState['attemptImpl'] = async () => makeResponse(),
): void {
  mockState.calls.length = 0
  mockState.delays.length = 0
  mockState.attemptImpl = attemptImpl
}

test('re-exports httpRequestAttempt and readIncomingResponse', () => {
  assert.equal(typeof httpRequestAttempt, 'function')
  assert.equal(typeof readIncomingResponse, 'function')
})

test('httpRequest passes default options and returns response on first success', async () => {
  resetMock(async () => makeResponse({ status: 200 }))
  const res = await httpRequest('https://example.test/data')

  assert.equal(res.status, 200)
  assert.equal(mockState.calls.length, 1)
  assert.equal(mockState.calls[0]?.url, 'https://example.test/data')
  assert.equal(mockState.calls[0]?.options.method, 'GET')
  assert.equal(mockState.calls[0]?.options.followRedirects, true)
  assert.equal(mockState.calls[0]?.options.maxRedirects, 5)
  assert.equal(mockState.calls[0]?.options.stream, false)
  assert.equal(mockState.calls[0]?.options.timeout, 30_000)
  assert.deepEqual(mockState.delays, [])
})

test('httpRequest rejects stream body when retries > 0 and disables redirects when retries === 0', async () => {
  resetMock()
  const streamBody = new PassThrough()

  await assert.rejects(
    () =>
      httpRequest('https://example.test/upload', {
        body: streamBody,
        retries: 1,
      }),
    err =>
      err instanceof Error &&
      err.message.includes('Streaming body (Readable/FormData) cannot be used'),
  )
  assert.equal(mockState.calls.length, 0)

  await httpRequest('https://example.test/upload', {
    body: streamBody,
    followRedirects: true,
    retries: 0,
  })
  assert.equal(mockState.calls.length, 1)
  assert.equal(mockState.calls[0]?.options.followRedirects, false)
})

test('httpRequest retries with exponential backoff, caps at retryDelayMax, and stamps retry headers', async () => {
  let attempt = 0
  resetMock(async () => {
    attempt += 1
    if (attempt < 4) {
      throw new Error(`boom ${attempt}`)
    }
    return makeResponse({ status: 200 })
  })

  const callerHeaders = { Authorization: 'Bearer tok' }
  const res = await httpRequest('https://example.test/retry', {
    headers: callerHeaders,
    retries: 3,
    retryDelay: 1000,
    retryDelayMax: 2500,
  })

  assert.equal(res.status, 200)
  assert.equal(mockState.calls.length, 4)
  assert.deepEqual(mockState.delays, [1000, 2000, 2500])

  assert.deepEqual(callerHeaders, { Authorization: 'Bearer tok' })
  assert.deepEqual(mockState.calls[0]?.options.headers, {
    Authorization: 'Bearer tok',
  })
  assert.deepEqual(mockState.calls[1]?.options.headers, {
    Authorization: 'Bearer tok',
    'Retry-After': '1',
    'Retry-Attempt': '1',
    'Retry-Max': '3',
  })
  assert.deepEqual(mockState.calls[2]?.options.headers, {
    Authorization: 'Bearer tok',
    'Retry-After': '2',
    'Retry-Attempt': '2',
    'Retry-Max': '3',
  })
  assert.deepEqual(mockState.calls[3]?.options.headers, {
    Authorization: 'Bearer tok',
    'Retry-After': '3',
    'Retry-Attempt': '3',
    'Retry-Max': '3',
  })
})

test('httpRequest supports onRetry returning false, numeric override, clamped negative, NaN, and undefined', async () => {
  const retryArgs: Array<{
    attempt: number
    delayMs: number
    error: unknown
  }> = []

  let count = 0
  resetMock(async () => {
    count += 1
    throw new Error(`err-${count}`)
  })

  await assert.rejects(
    () =>
      httpRequest('https://example.test/on-retry-stop', {
        onRetry(attempt, error, delayMs) {
          retryArgs.push({ attempt, delayMs, error })
          if (attempt === 1) {
            return -50
          }
          if (attempt === 2) {
            return Number.NaN
          }
          if (attempt === 3) {
            return undefined
          }
          return false
        },
        retries: 5,
        retryDelay: 100,
      }),
    err => err instanceof Error && err.message === 'err-4',
  )

  assert.equal(mockState.calls.length, 4)
  assert.deepEqual(mockState.delays, [0, 200, 400])
  assert.equal(retryArgs.length, 4)
  assert.equal(retryArgs[0]?.attempt, 1)
  assert.equal(retryArgs[0]?.delayMs, 100)
  assert.equal(retryArgs[3]?.attempt, 4)
  assert.equal(retryArgs[3]?.delayMs, 800)

  let numCount = 0
  resetMock(async () => {
    numCount += 1
    if (numCount === 1) {
      throw new Error('transient')
    }
    return makeResponse({ status: 200 })
  })

  const okRes = await httpRequest('https://example.test/on-retry-number', {
    onRetry: () => 2500,
    retries: 1,
    retryDelay: 100,
  })
  assert.equal(okRes.status, 200)
  assert.deepEqual(mockState.delays, [2500])
  assert.equal(mockState.calls[1]?.options.headers?.['Retry-After'], '3')
})

test('httpRequest throwOnError throws HttpResponseError for non-2xx and allows retries', async () => {
  const errRes = makeResponse({
    ok: false,
    status: 503,
    statusText: 'Service Unavailable',
  })
  resetMock(async () => errRes)

  const nonThrow = await httpRequest('https://example.test/503', {
    throwOnError: false,
  })
  assert.equal(nonThrow.status, 503)

  resetMock(async () => errRes)
  await assert.rejects(
    () =>
      httpRequest('https://example.test/503', {
        retries: 1,
        retryDelay: 10,
        throwOnError: true,
      }),
    err => err instanceof HttpResponseError && err.response === errRes,
  )
  assert.equal(mockState.calls.length, 2)
  assert.deepEqual(mockState.delays, [10])
})

test('httpRequest stops retrying immediately when signal is aborted', async () => {
  const ac = new AbortController()
  resetMock(async () => {
    ac.abort()
    throw new Error('aborted')
  })

  await assert.rejects(
    () =>
      httpRequest('https://example.test/abort', {
        retries: 3,
        signal: ac.signal,
      }),
    err => err instanceof Error && err.message === 'aborted',
  )
  assert.equal(mockState.calls.length, 1)
  assert.deepEqual(mockState.delays, [])
})

test('httpRequest throws fallback error when no attempt runs (retries < 0)', async () => {
  resetMock()
  await assert.rejects(
    () => httpRequest('https://example.test/negative-retries', { retries: -1 }),
    err =>
      err instanceof Error && err.message === 'Request failed after retries',
  )
  assert.equal(mockState.calls.length, 0)
})
