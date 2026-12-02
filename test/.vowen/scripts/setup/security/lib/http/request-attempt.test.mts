import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { PassThrough, Readable } from 'node:stream'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'
import { brotliCompressSync, gzipSync } from 'node:zlib'

import type { IncomingHttpHeaders } from 'node:http'

import type {
  HttpHookRequestInfo,
  HttpHookResponseInfo,
  IncomingResponse,
} from '../../../../../../../packages/pasta/src/http-request/request-types.mts'

interface RecordedRequestCall {
  options: Record<string, unknown>
  protocol: 'http' | 'https'
  request: FakeClientRequest
}

class FakeClientRequest extends EventEmitter {
  destroyed = false
  ended = false
  written: Array<Buffer | string> = []

  destroy(): this {
    this.destroyed = true
    return this
  }

  end(chunk?: Buffer | string): this {
    if (chunk !== undefined) {
      this.written.push(chunk)
    }
    this.ended = true
    this.emit('finish')
    return this
  }

  write(chunk: Buffer | string): boolean {
    this.written.push(chunk)
    return true
  }
}

class FakeIncomingResponse extends EventEmitter {
  destroyed = false
  headers: IncomingHttpHeaders
  resumed = false
  statusCode: number | undefined
  statusMessage: string | undefined

  constructor(
    init: {
      headers?: IncomingHttpHeaders | undefined
      statusCode?: number | undefined
      statusMessage?: string | undefined
    } = {},
  ) {
    super()
    this.headers = init.headers ?? {}
    this.statusCode = init.statusCode
    this.statusMessage = init.statusMessage
  }

  destroy(): this {
    this.destroyed = true
    return this
  }

  resume(): this {
    this.resumed = true
    return this
  }
}

interface MockState {
  calls: RecordedRequestCall[]
  handler: (
    protocol: 'http' | 'https',
    options: Record<string, unknown>,
    req: FakeClientRequest,
    callback: (res: IncomingResponse) => void,
  ) => void
}

const REQUEST_ATTEMPT_URL = new URL(
  '../../../../../../../.vowen/scripts/setup/security/lib/http/request-attempt.mts',
  import.meta.url,
).href

const SHARED_MOCK_URL = `${
  pathToFileURL(
    new URL(
      '../../../../../../../packages/pasta/src/http-request/shared.mts',
      import.meta.url,
    ).pathname,
  ).href
}?vowen-setup-request-attempt-shared-mock`

const MOCK_KEY = Symbol.for('vowen.setup.requestAttempt.test.mockState')

const mockState: MockState = {
  calls: [],
  handler: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

registerHooks({
  load(url, context, nextLoad) {
    if (url === SHARED_MOCK_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.setup.requestAttempt.test.mockState')]
const makeModule = protocol => ({
  request(options, callback) {
    const req = new state.FakeClientRequest()
    state.calls.push({ options, protocol, request: req })
    queueMicrotask(() => state.handler(protocol, options, req, callback))
    return req
  },
})
export const getHttp = () => makeModule('http')
export const getHttps = () => makeModule('https')
`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === REQUEST_ATTEMPT_URL &&
      specifier.endsWith('/packages/pasta/src/http-request/shared.mts')
    ) {
      return {
        shortCircuit: true,
        url: SHARED_MOCK_URL,
      }
    }
    return nextResolve(specifier, context)
  },
})
;(
  mockState as unknown as {
    FakeClientRequest: typeof FakeClientRequest
  }
).FakeClientRequest = FakeClientRequest

const { httpRequestAttempt } =
  await import('../../../../../../../.vowen/scripts/setup/security/lib/http/request-attempt.mts')

function makeRes(
  init: {
    headers?: IncomingHttpHeaders | undefined
    statusCode?: number | undefined
    statusMessage?: string | undefined
  } = {},
): FakeIncomingResponse {
  return new FakeIncomingResponse(init)
}

function asIncoming(res: FakeIncomingResponse): IncomingResponse {
  return res as unknown as IncomingResponse
}

describe('httpRequestAttempt', () => {
  beforeEach(() => {
    mockState.calls.length = 0
    mockState.handler = () => {}
  })

  it('sends GET over HTTP with default headers, parses JSON/text/arrayBuffer, and fires hooks', async () => {
    const reqHooks: HttpHookRequestInfo[] = []
    const resHooks: HttpHookResponseInfo[] = []
    const payload = JSON.stringify({ hello: 'world' })

    mockState.handler = (_protocol, _options, _req, cb) => {
      const res = makeRes({
        headers: { 'content-type': 'application/json' },
        statusCode: 200,
        statusMessage: 'OK',
      })
      cb(asIncoming(res))
      // Slice from a larger backing buffer to verify byteOffset/byteLength slicing.
      const backing = Buffer.from(`XX${payload}YY`, 'utf8')
      const sliced = backing.subarray(2, 2 + payload.length)
      res.emit('data', sliced)
      res.emit('end')
    }

    const response = await httpRequestAttempt(
      'http://example.test:8080/items?page=1',
      {
        hooks: {
          onRequest: info => reqHooks.push(info),
          onResponse: info => resHooks.push(info),
        },
      },
    )

    assert.equal(mockState.calls.length, 1)
    const call = mockState.calls[0]!
    assert.equal(call.protocol, 'http')
    assert.equal(call.options['hostname'], 'example.test')
    assert.equal(call.options['port'], '8080')
    assert.equal(call.options['path'], '/items?page=1')
    assert.equal(call.options['method'], 'GET')
    assert.equal(call.options['timeout'], 30_000)
    assert.equal(call.request.ended, true)

    const sentHeaders = call.options['headers'] as Record<string, string>
    assert.equal(sentHeaders['Accept-Encoding'], 'gzip, br')
    assert.ok(sentHeaders['User-Agent'])

    assert.equal(response.ok, true)
    assert.equal(response.status, 200)
    assert.equal(response.statusText, 'OK')
    assert.equal(response.text(), payload)
    assert.deepEqual(response.json(), { hello: 'world' })
    assert.equal(Buffer.from(response.arrayBuffer()).toString('utf8'), payload)

    assert.equal(reqHooks.length, 1)
    assert.equal(reqHooks[0]?.method, 'GET')
    assert.equal(resHooks.length, 1)
    assert.equal(resHooks[0]?.status, 200)
    assert.equal(typeof resHooks[0]?.duration, 'number')
  })

  it('uses HTTPS, forwards ca (HTTPS only) and signal, and handles undefined statusCode/statusMessage', async () => {
    const ac = new AbortController()
    const ca = ['---CERT---']

    mockState.handler = (_protocol, _options, _req, cb) => {
      const res = makeRes()
      cb(asIncoming(res))
      res.emit('data', Buffer.from('plain'))
      res.emit('end')
    }

    const res = await httpRequestAttempt('https://secure.test/check', {
      ca,
      headers: {
        'Accept-Encoding': 'identity',
      },
      method: 'HEAD',
      signal: ac.signal,
      timeout: 5000,
    })

    assert.equal(mockState.calls[0]?.protocol, 'https')
    assert.deepEqual(mockState.calls[0]?.options['ca'], ca)
    assert.equal(mockState.calls[0]?.options['signal'], ac.signal)
    const httpsHeaders = mockState.calls[0]?.options['headers'] as
      | Record<string, string>
      | undefined
    assert.equal(httpsHeaders?.['Accept-Encoding'], 'identity')
    assert.equal(res.ok, false)
    assert.equal(res.status, 0)
    assert.equal(res.statusText, '')
  })

  it('does not attach ca on plain HTTP requests', async () => {
    mockState.handler = (_protocol, _options, _req, cb) => {
      const res = makeRes({ statusCode: 204, statusMessage: 'No Content' })
      cb(asIncoming(res))
      res.emit('end')
    }

    const res = await httpRequestAttempt('http://plain.test/x', {
      ca: ['---CERT---'],
    })
    assert.equal(res.status, 204)
    assert.equal('ca' in mockState.calls[0]!.options, false)
  })

  it('writes string/Buffer bodies and merges duck-typed FormData getHeaders()', async () => {
    mockState.handler = (_protocol, _options, _req, cb) => {
      const res = makeRes({ statusCode: 201, statusMessage: 'Created' })
      cb(asIncoming(res))
      res.emit('end')
    }

    await httpRequestAttempt('http://api.test/str', {
      body: 'raw-string',
      method: 'POST',
    })
    assert.deepEqual(mockState.calls[0]?.request.written, ['raw-string'])
    assert.equal(mockState.calls[0]?.request.ended, true)

    const duckBody = Object.assign(Readable.from(['part-1']), {
      getHeaders: () => ({
        'Content-Type': 'multipart/form-data; boundary=abc',
        'X-From-Form': '1',
      }),
    })
    mockState.handler = (_protocol, _options, req, cb) => {
      const reply = () => {
        const res = makeRes({ statusCode: 200, statusMessage: 'OK' })
        cb(asIncoming(res))
        res.emit('end')
      }
      if (req.ended) {
        reply()
      } else {
        req.once('finish', reply)
      }
    }

    await httpRequestAttempt('http://api.test/upload', {
      body: duckBody,
      headers: {
        'X-From-Form': 'override',
      },
      method: 'POST',
    })

    const sentHeaders = mockState.calls[1]?.options['headers'] as Record<
      string,
      string
    >
    assert.equal(
      sentHeaders['Content-Type'],
      'multipart/form-data; boundary=abc',
    )
    assert.equal(sentHeaders['X-From-Form'], 'override')
    assert.equal(
      mockState.calls[1]?.request.written
        .map(chunk => Buffer.from(chunk).toString('utf8'))
        .join(''),
      'part-1',
    )

    // Buffer body
    mockState.handler = (_protocol, _options, _req, cb) => {
      const res = makeRes({ statusCode: 200, statusMessage: 'OK' })
      cb(asIncoming(res))
      res.emit('end')
    }
    await httpRequestAttempt('http://api.test/buf', {
      body: Buffer.from('buf-bytes'),
      method: 'POST',
    })
    assert.deepEqual(mockState.calls[2]?.request.written, [
      Buffer.from('buf-bytes'),
    ])
  })

  it('destroys stream body and rejects when body stream emits an error', async () => {
    const streamErr = new Error('stream read failed')
    const stream = new PassThrough()
    let destroyed = false
    const origDestroy = stream.destroy.bind(stream)
    stream.destroy = ((err?: Error) => {
      destroyed = true
      return origDestroy(err)
    }) as typeof stream.destroy

    const hookErrors: Array<Error | undefined> = []

    mockState.handler = () => {
      stream.emit('error', streamErr)
    }

    await assert.rejects(
      httpRequestAttempt('http://api.test/stream-err', {
        body: stream,
        hooks: {
          onResponse: info => {
            hookErrors.push(info.error)
          },
        },
        method: 'POST',
      }),
      err => err === streamErr,
    )

    assert.equal(destroyed, true)
    assert.equal(mockState.calls[0]?.request.destroyed, true)
    assert.deepEqual(hookErrors, [streamErr])
  })

  it('decompresses gzip and br responses and falls back to raw bytes on invalid compressed data', async () => {
    const gzData = gzipSync(Buffer.from('gzipped-body'))
    mockState.handler = (_protocol, _options, _req, cb) => {
      const res = makeRes({
        headers: { 'content-encoding': 'gzip' },
        statusCode: 200,
      })
      cb(asIncoming(res))
      res.emit('data', gzData)
      res.emit('end')
    }
    const gzRes = await httpRequestAttempt('http://api.test/gz', {})
    assert.equal(gzRes.text(), 'gzipped-body')

    const brData = brotliCompressSync(Buffer.from('brotli-body'))
    mockState.handler = (_protocol, _options, _req, cb) => {
      const res = makeRes({
        headers: { 'content-encoding': 'br' },
        statusCode: 200,
      })
      cb(asIncoming(res))
      res.emit('data', brData)
      res.emit('end')
    }
    const brRes = await httpRequestAttempt('http://api.test/br', {})
    assert.equal(brRes.text(), 'brotli-body')

    const corrupt = Buffer.from('not-valid-gzip')
    mockState.handler = (_protocol, _options, _req, cb) => {
      const res = makeRes({
        headers: { 'content-encoding': 'gzip' },
        statusCode: 200,
      })
      cb(asIncoming(res))
      res.emit('data', corrupt)
      res.emit('end')
    }
    const fallbackRes = await httpRequestAttempt('http://api.test/corrupt', {})
    assert.deepEqual(fallbackRes.body, corrupt)
  })

  it('swallows errors thrown by hooks.onResponse', async () => {
    mockState.handler = (_protocol, _options, _req, cb) => {
      const res = makeRes({ statusCode: 200, statusMessage: 'OK' })
      cb(asIncoming(res))
      res.emit('end')
    }

    const res = await httpRequestAttempt('http://api.test/hook-throw', {
      hooks: {
        onResponse: () => {
          throw new Error('hook crashed')
        },
      },
    })
    assert.equal(res.status, 200)
  })

  it('supports stream mode without Accept-Encoding and guards json()', async () => {
    let rawRes!: FakeIncomingResponse
    mockState.handler = (_protocol, _options, _req, cb) => {
      rawRes = makeRes({
        headers: { 'content-length': '10' },
        statusCode: 200,
        statusMessage: 'OK',
      })
      cb(asIncoming(rawRes))
    }

    const res = await httpRequestAttempt('http://api.test/download', {
      stream: true,
    })

    const sentHeaders = mockState.calls[0]?.options['headers'] as Record<
      string,
      string
    >
    assert.equal('Accept-Encoding' in sentHeaders, false)
    assert.equal(res.ok, true)
    assert.equal(res.status, 200)
    assert.equal(res.statusText, 'OK')
    assert.equal(res.body.length, 0)
    assert.equal(res.arrayBuffer().byteLength, 0)
    assert.equal(res.text(), '')
    assert.equal(res.rawResponse, asIncoming(rawRes))
    assert.throws(() => res.json(), {
      message: 'Cannot parse JSON from a streaming response',
    })

    // Undefined statusCode/statusMessage in stream mode
    mockState.handler = (_protocol, _options, _req, cb) => {
      cb(asIncoming(makeRes()))
    }
    const emptyRes = await httpRequestAttempt(
      'http://api.test/download-empty',
      {
        stream: true,
      },
    )
    assert.equal(emptyRes.ok, false)
    assert.equal(emptyRes.status, 0)
    assert.equal(emptyRes.statusText, '')
  })

  it('enforces maxResponseSize and ignores late end, error, and resolve events after settlement', async () => {
    mockState.handler = (_protocol, _options, _req, cb) => {
      const res = makeRes({ statusCode: 200 })
      cb(asIncoming(res))
      res.emit('data', Buffer.alloc(600))
      res.emit('data', Buffer.alloc(600))
      // Emit late 'error' and 'end' after settled becomes true to exercise settled guards.
      res.emit('error', new Error('late error after maxResponseSize'))
      res.emit('end')
    }

    await assert.rejects(
      httpRequestAttempt('http://api.test/huge', {
        maxResponseSize: 1024,
      }),
      /Response exceeds maximum size limit/,
    )
    assert.equal(mockState.calls[0]?.request.destroyed, true)

    // Race async gzip decodeBody against request error so resolveOnce sees settled === true.
    mockState.handler = (_protocol, _options, req, cb) => {
      const res = makeRes({
        headers: { 'content-encoding': 'gzip' },
        statusCode: 200,
      })
      cb(asIncoming(res))
      res.emit('data', gzipSync(Buffer.from('delayed')))
      res.emit('end')
      req.emit('error', new Error('aborted mid-decode'))
    }
    await assert.rejects(
      httpRequestAttempt('http://api.test/race-decode', {}),
      /GET request failed: http:\/\/api\.test\/race-decode/,
    )
    // Allow the async gzip decode promise to settle and hit resolveOnce's settled guard.
    await new Promise<void>(resolve => setTimeout(resolve, 20))
  })

  it('rejects on response error, enriched request error, and request timeout', async () => {
    const resErr = new Error('socket hang up')
    mockState.handler = (_protocol, _options, _req, cb) => {
      const res = makeRes({ statusCode: 200 })
      cb(asIncoming(res))
      res.emit('error', resErr)
    }
    await assert.rejects(
      httpRequestAttempt('http://api.test/res-err', {}),
      err => err === resErr,
    )

    const errno = Object.assign(new Error('connect ECONNREFUSED'), {
      code: 'ECONNREFUSED',
    })
    mockState.handler = (_protocol, _options, req) => {
      req.emit('error', errno)
    }
    await assert.rejects(
      httpRequestAttempt('http://api.test/req-err', { method: 'POST' }),
      (err: Error & { cause?: unknown }) =>
        err.message.includes('POST request failed: http://api.test/req-err') &&
        err.message.includes('Connection refused') &&
        err.cause === errno,
    )

    mockState.handler = (_protocol, _options, req) => {
      req.emit('timeout')
    }
    await assert.rejects(
      httpRequestAttempt('http://api.test/slow', {
        method: 'DELETE',
        timeout: 123,
      }),
      /DELETE request timed out after 123ms: http:\/\/api\.test\/slow/,
    )
    assert.equal(mockState.calls[2]?.request.destroyed, true)
  })

  it('follows same-origin and relative redirects while preserving auth headers, and strips sensitive headers cross-origin', async () => {
    let step = 0
    mockState.handler = (_protocol, _options, _req, cb) => {
      step += 1
      if (step === 1) {
        const res = makeRes({
          headers: { location: '/step-2?q=1' },
          statusCode: 302,
          statusMessage: 'Found',
        })
        cb(asIncoming(res))
        assert.equal(res.resumed, true)
        return
      }
      if (step === 2) {
        const res = makeRes({
          headers: { location: 'http://other.test/final' },
          statusCode: 307,
          statusMessage: 'Temporary Redirect',
        })
        cb(asIncoming(res))
        return
      }
      const res = makeRes({ statusCode: 200, statusMessage: 'OK' })
      cb(asIncoming(res))
      res.emit('data', Buffer.from('done'))
      res.emit('end')
    }

    const res = await httpRequestAttempt('http://origin.test/start', {
      headers: {
        Authorization: 'Bearer secret',
        Cookie: 'sid=1',
        'Proxy-Authenticate': 'Basic',
        'Proxy-Authorization': 'Basic x',
        'X-Trace': 'keep-me',
      },
    })

    assert.equal(res.text(), 'done')
    assert.equal(mockState.calls.length, 3)

    // Step 2 (same origin): sensitive headers preserved.
    const step2Headers = mockState.calls[1]?.options['headers'] as Record<
      string,
      string
    >
    assert.equal(step2Headers['Authorization'], 'Bearer secret')
    assert.equal(step2Headers['Cookie'], 'sid=1')
    assert.equal(step2Headers['X-Trace'], 'keep-me')
    assert.equal(mockState.calls[1]?.options['path'], '/step-2?q=1')

    // Step 3 (cross-origin): sensitive headers stripped, X-Trace preserved.
    const step3Headers = mockState.calls[2]?.options['headers'] as Record<
      string,
      string
    >
    assert.equal('Authorization' in step3Headers, false)
    assert.equal('Cookie' in step3Headers, false)
    assert.equal('Proxy-Authenticate' in step3Headers, false)
    assert.equal('Proxy-Authorization' in step3Headers, false)
    assert.equal(step3Headers['X-Trace'], 'keep-me')
  })

  it('does not follow redirects when followRedirects is false or location header is absent', async () => {
    mockState.handler = (_protocol, _options, _req, cb) => {
      const res = makeRes({
        headers: { location: 'http://origin.test/next' },
        statusCode: 302,
      })
      cb(asIncoming(res))
      res.emit('end')
    }
    const noFollow = await httpRequestAttempt('http://origin.test/a', {
      followRedirects: false,
    })
    assert.equal(noFollow.status, 302)
    assert.equal(mockState.calls.length, 1)

    mockState.handler = (_protocol, _options, _req, cb) => {
      const res = makeRes({ statusCode: 302 })
      cb(asIncoming(res))
      res.emit('end')
    }
    const noLocation = await httpRequestAttempt('http://origin.test/b', {})
    assert.equal(noLocation.status, 302)
    assert.equal(mockState.calls.length, 2)
  })

  it('rejects on maxRedirects exceeded, unsupported redirect scheme, HTTPS->HTTP downgrade, and synchronous callback throws', async () => {
    const responseEvents: HttpHookResponseInfo[] = []

    mockState.handler = (_protocol, _options, _req, cb) => {
      const res = makeRes({
        headers: { location: 'http://origin.test/loop' },
        statusCode: 301,
        statusMessage: 'Moved Permanently',
      })
      cb(asIncoming(res))
    }
    await assert.rejects(
      httpRequestAttempt('http://origin.test/start', {
        hooks: { onResponse: info => responseEvents.push(info) },
        maxRedirects: 0,
      }),
      /Too many redirects \(exceeded maximum: 0\)/,
    )
    // Hook emitted once for the 301 without a second error hook.
    assert.equal(responseEvents.length, 1)
    assert.equal(responseEvents[0]?.status, 301)

    mockState.handler = (_protocol, _options, _req, cb) => {
      const res = makeRes({
        headers: { location: 'ftp://files.test/a.tar.gz' },
        statusCode: 302,
      })
      cb(asIncoming(res))
    }
    await assert.rejects(
      httpRequestAttempt('http://origin.test/ftp', {}),
      /Redirect Location has an unsupported scheme: ftp:\/\/files\.test\/a\.tar\.gz/,
    )

    mockState.handler = (_protocol, _options, _req, cb) => {
      const res = makeRes({
        headers: { location: 'http://insecure.test/plain' },
        statusCode: 302,
      })
      cb(asIncoming(res))
    }
    await assert.rejects(
      httpRequestAttempt('https://secure.test/start', {}),
      /Redirect from HTTPS to HTTP is not allowed: http:\/\/insecure\.test\/plain/,
    )

    // Non-Error throw inside response callback (exercises `catch (e)` fallback).
    mockState.handler = (_protocol, _options, _req, cb) => {
      const res = makeRes({
        headers: { location: '/next' },
        statusCode: 302,
      })
      res.resume = () => {
        throw 'sync-non-error'
      }
      cb(asIncoming(res))
    }
    await assert.rejects(
      httpRequestAttempt('http://origin.test/throw-str', {}),
      { message: 'sync-non-error' },
    )

    // Malformed redirect Location (Error throw inside response callback).
    mockState.handler = (_protocol, _options, _req, cb) => {
      const res = makeRes({
        headers: { location: 'http://[invalid-ipv6' },
        statusCode: 302,
      })
      cb(asIncoming(res))
    }
    await assert.rejects(
      httpRequestAttempt('http://origin.test/bad-url', {}),
      TypeError,
    )
  })
})
