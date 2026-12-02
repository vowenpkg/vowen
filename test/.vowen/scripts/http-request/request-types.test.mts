import assert from 'node:assert/strict'
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'

import type {
  HttpHookRequestInfo,
  HttpHookResponseInfo,
  HttpHooks,
  HttpRequestOptions,
  IncomingRequest,
  IncomingResponse,
} from '../../../../.vowen/scripts/http-request/request-types.mts'

describe('http-request/request-types', () => {
  it('loads as a type-only module at runtime', async () => {
    const mod =
      await import('../../../../.vowen/scripts/http-request/request-types.mts')
    assert.equal(typeof mod, 'object')
    assert.deepEqual(Object.keys(mod), [])
  })

  it('supports all hook, message, and request option shapes', () => {
    const reqMsg: IncomingRequest = new IncomingMessage(new Socket())
    const resMsg: IncomingResponse = new IncomingMessage(new Socket())

    const requestEvents: HttpHookRequestInfo[] = []
    const responseEvents: HttpHookResponseInfo[] = []

    const hooks: HttpHooks = {
      onRequest(info) {
        requestEvents.push(info)
      },
      onResponse(info) {
        responseEvents.push(info)
      },
    }

    const ac = new AbortController()
    const streamBody = Readable.from(['chunk'])

    const stringOptions: HttpRequestOptions = {
      body: '{"ok":true}',
      ca: ['-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----'],
      followRedirects: true,
      headers: {
        Authorization: 'Bearer token',
        'Content-Type': 'application/json',
      },
      hooks,
      maxRedirects: 3,
      maxResponseSize: 1024,
      method: 'POST',
      onRetry: (attempt, _error, delay) => (attempt > 1 ? false : delay * 2),
      retries: 2,
      retryDelay: 500,
      retryDelayMax: 5000,
      signal: ac.signal,
      stream: false,
      throwOnError: true,
      timeout: 15_000,
    }

    const bufferOptions: HttpRequestOptions = {
      body: Buffer.from([1, 2, 3]),
      followRedirects: false,
      stream: true,
    }

    const streamOptions: HttpRequestOptions = {
      body: streamBody,
      onRetry: () => undefined,
    }

    hooks.onRequest?.({
      headers: stringOptions.headers ?? {},
      method: stringOptions.method ?? 'GET',
      timeout: stringOptions.timeout ?? 30_000,
      url: 'https://example.test/api',
    })
    hooks.onResponse?.({
      duration: 12,
      headers: { 'content-type': 'application/json' },
      method: 'POST',
      status: 200,
      statusText: 'OK',
      url: 'https://example.test/api',
    })
    hooks.onResponse?.({
      duration: 5,
      error: new Error('boom'),
      method: 'GET',
      url: 'https://example.test/fail',
    })

    assert.ok(reqMsg instanceof IncomingMessage)
    assert.ok(resMsg instanceof IncomingMessage)
    assert.equal(requestEvents.length, 1)
    assert.equal(responseEvents.length, 2)
    assert.equal(stringOptions.onRetry?.(1, new Error('x'), 100), 200)
    assert.equal(stringOptions.onRetry?.(2, new Error('x'), 100), false)
    assert.equal(bufferOptions.stream, true)
    assert.equal(streamOptions.onRetry?.(1, new Error('x'), 100), undefined)
  })
})
