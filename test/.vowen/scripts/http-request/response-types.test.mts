import assert from 'node:assert/strict'
import test from 'node:test'

import { HttpResponseError } from '../../../../.vowen/scripts/http-request/response-types.mts'

import type { HttpResponse } from '../../../../.vowen/scripts/http-request/response-types.mts'

function makeResponse(overrides: Partial<HttpResponse> = {}): HttpResponse {
  const body = Buffer.from('error body', 'utf8')
  return {
    arrayBuffer: () =>
      body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    body,
    headers: { 'content-type': 'text/plain' },
    json<T = unknown>(): T {
      return JSON.parse(body.toString('utf8')) as T
    },
    ok: false,
    status: 500,
    statusText: 'Internal Server Error',
    text: () => body.toString('utf8'),
    ...overrides,
  }
}

test('HttpResponseError formats default message from status and statusText', () => {
  const response = makeResponse({
    status: 404,
    statusText: 'Not Found',
  })
  const err = new HttpResponseError(response)

  assert.ok(err instanceof Error)
  assert.ok(err instanceof HttpResponseError)
  assert.equal(err.name, 'HttpResponseError')
  assert.equal(err.message, 'HTTP 404: Not Found')
  assert.equal(err.response, response)
  assert.ok(typeof err.stack === 'string' && err.stack.length > 0)
})

test('HttpResponseError uses fallback values when status or statusText is missing', () => {
  const response = makeResponse({
    status: undefined as unknown as number,
    statusText: '',
  })
  const err = new HttpResponseError(response)

  assert.equal(err.message, 'HTTP unknown: No status message')
  assert.equal(err.response, response)
})

test('HttpResponseError uses custom message when provided', () => {
  const response = makeResponse({
    status: 503,
    statusText: 'Service Unavailable',
  })
  const err = new HttpResponseError(response, 'Custom failure message')

  assert.equal(err.message, 'Custom failure message')
  assert.equal(err.name, 'HttpResponseError')
  assert.equal(err.response, response)
})
