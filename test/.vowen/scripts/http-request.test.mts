import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  HttpRequestOptions,
  HttpResponse,
} from '../../../.vowen/scripts/http-request.mts'

interface MockCall {
  options: HttpRequestOptions | undefined
  url: string
}

const HTTP_REQUEST_URL = new URL(
  '../../../.vowen/scripts/http-request.mts',
  import.meta.url,
).href

const TARGET_REQUEST_SPECIFIER = './http-request/request.mts'
const MOCK_KEY = Symbol.for('vowen.httpRequest.test.mockState')

interface MockState {
  calls: MockCall[]
  impl: (
    url: string,
    options?: HttpRequestOptions | undefined,
  ) => Promise<HttpResponse>
}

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
  calls: [],
  impl: async () => makeResponse(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_URL = `${pathToFileURL(new URL('../../../.vowen/scripts/http-request/request.mts', import.meta.url).pathname).href}?vowen-http-request-mock`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === HTTP_REQUEST_URL &&
      specifier === TARGET_REQUEST_SPECIFIER
    ) {
      return {
        shortCircuit: true,
        url: MOCK_URL,
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === MOCK_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.httpRequest.test.mockState')]
export async function httpRequest(url, options) {
  state.calls.push({ url, options })
  return await state.impl(url, options)
}
`,
      }
    }
    return nextLoad(url, context)
  },
})

const { HttpResponseError, httpBytes, httpJson, httpRequest, httpText } =
  await import('../../../.vowen/scripts/http-request.mts')

function resetMock(impl: MockState['impl'] = async () => makeResponse()): void {
  mockState.calls.length = 0
  mockState.impl = impl
}

test('re-exports httpRequest and HttpResponseError', async () => {
  resetMock(async () => makeResponse({ status: 204, statusText: 'No Content' }))
  const res = await httpRequest('https://example.test/ping')
  assert.equal(res.status, 204)
  assert.equal(mockState.calls.length, 1)

  const err = new HttpResponseError(
    makeResponse({ ok: false, status: 503, statusText: 'Service Unavailable' }),
  )
  assert.equal(err.name, 'HttpResponseError')
  assert.equal(err.response.status, 503)
})

test('httpBytes sets Accept default, forwards overrides, and returns raw bytes', async () => {
  const bytes = Buffer.from([0x00, 0xff, 0x10])
  resetMock(async () => makeResponse({ body: bytes }))

  const defaultResult = await httpBytes('https://example.test/bin')
  assert.deepEqual(defaultResult, bytes)
  assert.equal(mockState.calls.length, 1)
  assert.equal(mockState.calls[0]?.url, 'https://example.test/bin')
  assert.deepEqual(mockState.calls[0]?.options, {
    body: undefined,
    headers: {
      Accept: 'application/octet-stream',
    },
  })

  resetMock(async () => makeResponse({ body: Buffer.from('tar') }))
  const overrideResult = await httpBytes('https://example.test/upload', {
    body: Buffer.from('payload'),
    headers: {
      Accept: 'application/x-tar',
      'X-Trace': 'abc',
    },
    method: 'POST',
    timeout: 1234,
  })
  assert.equal(Buffer.from(overrideResult).toString('utf8'), 'tar')
  assert.deepEqual(mockState.calls[0]?.options, {
    body: Buffer.from('payload'),
    headers: {
      Accept: 'application/x-tar',
      'X-Trace': 'abc',
    },
    method: 'POST',
    timeout: 1234,
  })
})

test('httpBytes throws HttpResponseError on non-2xx response', async () => {
  const failure = makeResponse({
    ok: false,
    status: 404,
    statusText: 'Not Found',
  })
  resetMock(async () => failure)

  await assert.rejects(
    () => httpBytes('https://example.test/missing'),
    err =>
      err instanceof HttpResponseError &&
      err.response === failure &&
      err.message.includes('404'),
  )
})

test('httpJson sets Accept/Content-Type defaults, lets user headers win, and parses JSON', async () => {
  resetMock(async () =>
    makeResponse({ body: Buffer.from('{"ok":true,"count":2}', 'utf8') }),
  )

  const getResult = await httpJson<{ count: number; ok: boolean }>(
    'https://example.test/items',
  )
  assert.deepEqual(getResult, { count: 2, ok: true })
  assert.deepEqual(mockState.calls[0]?.options, {
    body: undefined,
    headers: {
      Accept: 'application/json',
    },
  })

  resetMock(async () => makeResponse({ body: Buffer.from('{"id":1}', 'utf8') }))
  const postDefaultResult = await httpJson<{ id: number }>(
    'https://example.test/items',
    {
      body: '{"name":"a"}',
      method: 'POST',
    },
  )
  assert.deepEqual(postDefaultResult, { id: 1 })
  assert.deepEqual(mockState.calls[0]?.options, {
    body: '{"name":"a"}',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    method: 'POST',
  })

  resetMock(async () =>
    makeResponse({ body: Buffer.from('{"patched":true}', 'utf8') }),
  )
  await httpJson('https://example.test/items/1', {
    body: '{"x":1}',
    headers: {
      Accept: 'application/vnd.api+json',
      'Content-Type': 'application/merge-patch+json',
    },
    method: 'PATCH',
    retries: 2,
  })
  assert.deepEqual(mockState.calls[0]?.options, {
    body: '{"x":1}',
    headers: {
      Accept: 'application/vnd.api+json',
      'Content-Type': 'application/merge-patch+json',
    },
    method: 'PATCH',
    retries: 2,
  })
})

test('httpJson throws HttpResponseError on non-2xx and wraps JSON parse errors with cause', async () => {
  const failure = makeResponse({
    ok: false,
    status: 500,
    statusText: 'Internal Server Error',
  })
  resetMock(async () => failure)

  await assert.rejects(
    () => httpJson('https://example.test/fail'),
    err => err instanceof HttpResponseError && err.response === failure,
  )

  const syntaxErr = new SyntaxError('Unexpected token <')
  resetMock(async () =>
    makeResponse({
      json: () => {
        throw syntaxErr
      },
      ok: true,
    }),
  )

  await assert.rejects(
    () => httpJson('https://example.test/bad-json'),
    err =>
      err instanceof Error &&
      err.message.includes('Failed to parse JSON response') &&
      err.cause === syntaxErr,
  )
})

test('httpText sets Accept/Content-Type defaults, forwards overrides, and handles non-2xx', async () => {
  resetMock(async () => makeResponse({ body: Buffer.from('hello world') }))
  const textDefault = await httpText('https://example.test/hello')
  assert.equal(textDefault, 'hello world')
  assert.deepEqual(mockState.calls[0]?.options, {
    body: undefined,
    headers: {
      Accept: 'text/plain',
    },
  })

  resetMock(async () => makeResponse({ body: Buffer.from('accepted') }))
  const textWithBody = await httpText('https://example.test/note', {
    body: 'note body',
    method: 'POST',
  })
  assert.equal(textWithBody, 'accepted')
  assert.deepEqual(mockState.calls[0]?.options, {
    body: 'note body',
    headers: {
      Accept: 'text/plain',
      'Content-Type': 'text/plain',
    },
    method: 'POST',
  })

  resetMock(async () => makeResponse({ body: Buffer.from('<html></html>') }))
  const textOverride = await httpText('https://example.test/page', {
    body: '<p>hi</p>',
    headers: {
      Accept: 'text/html',
      'Content-Type': 'text/html',
    },
    method: 'PUT',
  })
  assert.equal(textOverride, '<html></html>')
  assert.deepEqual(mockState.calls[0]?.options, {
    body: '<p>hi</p>',
    headers: {
      Accept: 'text/html',
      'Content-Type': 'text/html',
    },
    method: 'PUT',
  })

  const failure = makeResponse({
    ok: false,
    status: 403,
    statusText: 'Forbidden',
  })
  resetMock(async () => failure)
  await assert.rejects(
    () => httpText('https://example.test/forbidden'),
    err => err instanceof HttpResponseError && err.response === failure,
  )
})
