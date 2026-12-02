import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { finished } from 'node:stream/promises'
import test from 'node:test'

import { dispatchResponsesRequest } from '../../../../../../.vowen/scripts/ai/balancer/responses/dispatch.mts'

import type {
  IncomingMessage,
  OutgoingHttpHeaders,
  ServerResponse,
} from 'node:http'

class FakeServerResponse extends EventEmitter {
  headersSent = false
  destroyed = false
  writableEnded = false
  statusCode = 200
  headers: OutgoingHttpHeaders = {}
  chunks: Buffer[] = []
  backpressureOnce = false
  writeReturnOverride: boolean | undefined = undefined

  writeHead(status: number, headers?: OutgoingHttpHeaders): this {
    this.statusCode = status
    if (headers) {
      for (const [key, value] of Object.entries(headers)) {
        this.headers[key.toLowerCase()] = value
      }
    }
    this.headersSent = true
    return this
  }

  write(chunk: string | Buffer): boolean {
    this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    if (this.writeReturnOverride !== undefined) {
      return this.writeReturnOverride
    }
    if (this.backpressureOnce) {
      this.backpressureOnce = false
      return false
    }
    return true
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

function makeRequest(options: {
  body?: Array<string | Buffer>
  headers?: IncomingMessage['headers']
  method?: string
  url?: string | undefined
  vowen?: unknown
}): IncomingMessage {
  const readable = Readable.from(options.body ?? []) as IncomingMessage & {
    vowen?: unknown
  }
  readable.method = options.method ?? 'POST'
  if ('url' in options) {
    readable.url = options.url
  } else {
    readable.url = '/v1/responses'
  }
  readable.headers = options.headers ?? {}
  if ('vowen' in options) {
    readable.vowen = options.vowen
  }
  return readable
}

function makeResponse(): FakeServerResponse & ServerResponse {
  return new FakeServerResponse() as unknown as FakeServerResponse &
    ServerResponse
}

function validResponsesPayload(
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    input: 'hi',
    model: 'claude-sonnet-4-6',
    ...extra,
  }
}

function sseFrame(event: string, data: Record<string, unknown>): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
}

test('dispatchResponsesRequest forwards non-Responses paths to handler unchanged', async () => {
  for (const url of ['/v1/messages', undefined]) {
    const req = makeRequest({ method: 'GET', url })
    const res = makeResponse()
    let seenReq: IncomingMessage | undefined
    let seenRes: ServerResponse | undefined
    await dispatchResponsesRequest(req, res, (r, s) => {
      seenReq = r
      seenRes = s
    })
    assert.equal(seenReq, req)
    assert.equal(seenRes, res)
  }
})

test('dispatchResponsesRequest rejects non-POST methods with 405', async () => {
  const req = makeRequest({ method: 'GET', url: '/responses?x=1' })
  const res = makeResponse()
  let called = false
  await dispatchResponsesRequest(req, res, () => {
    called = true
  })
  assert.equal(called, false)
  assert.equal(res.statusCode, 405)
  assert.deepEqual(res.bodyJson(), {
    error: {
      code: 'invalid_request_error',
      message: 'Responses requests require POST.',
      param: null,
      type: 'invalid_request_error',
    },
  })
})

test('dispatchResponsesRequest validates content-encoding, body size, JSON syntax, and schema', async () => {
  // Unsupported content-encoding -> 415
  const compressed = makeRequest({
    body: [JSON.stringify(validResponsesPayload())],
    headers: { 'content-encoding': 'gzip' },
  })
  const res415 = makeResponse()
  await dispatchResponsesRequest(compressed, res415, () => {})
  assert.equal(res415.statusCode, 415)
  assert.equal(
    (res415.bodyJson()['error'] as Record<string, unknown>)['message'],
    'Compressed Responses request bodies are not supported.',
  )

  // Oversized body -> 413 with string and Buffer chunks
  const oversized = makeRequest({
    body: ['hello ', Buffer.from('world!')],
    headers: { 'content-encoding': 'identity' },
  })
  const res413 = makeResponse()
  await dispatchResponsesRequest(oversized, res413, () => {}, {
    maxBodyBytes: 8,
  })
  assert.equal(res413.statusCode, 413)
  assert.equal(
    (res413.bodyJson()['error'] as Record<string, unknown>)['message'],
    'Responses request body exceeds the balancer limit.',
  )

  // Malformed JSON -> 400 generic message
  const badJson = makeRequest({ body: ['{not-json'] })
  const resBadJson = makeResponse()
  await dispatchResponsesRequest(badJson, resBadJson, () => {})
  assert.equal(resBadJson.statusCode, 400)
  assert.equal(
    (resBadJson.bodyJson()['error'] as Record<string, unknown>)['message'],
    'Malformed Responses request.',
  )

  // Invalid Responses request -> 400 ResponsesInputError message
  const missingModel = makeRequest({ body: [JSON.stringify({ input: 'hi' })] })
  const resMissingModel = makeResponse()
  await dispatchResponsesRequest(missingModel, resMissingModel, () => {})
  assert.equal(resMissingModel.statusCode, 400)
  assert.equal(
    (resMissingModel.bodyJson()['error'] as Record<string, unknown>)['message'],
    'Expected nonempty model.',
  )
})

test('dispatchResponsesRequest skips sending or handling when response is destroyed mid-read', async () => {
  const errReq = makeRequest({ body: ['{bad'] })
  const errRes = makeResponse()
  errRes.destroyed = true
  await dispatchResponsesRequest(errReq, errRes, () => {})
  assert.equal(errRes.headersSent, false)
  assert.equal(errRes.writableEnded, false)

  const req = Readable.from(
    (async function* () {
      yield Buffer.from(JSON.stringify(validResponsesPayload()))
    })(),
  ) as IncomingMessage
  req.url = '/responses'
  req.method = 'POST'
  req.headers = {}

  const res = makeResponse()
  // Destroy response before readResponsesRequest resolves
  queueMicrotask(() => {
    res.destroyed = true
  })
  let called = false
  await dispatchResponsesRequest(req, res, () => {
    called = true
  })
  assert.equal(called, false)
})

test('dispatchResponsesRequest translates headers and buffers non-streaming upstream JSON', async () => {
  const vowenTag = { route: 'test' }
  const req = makeRequest({
    body: [JSON.stringify(validResponsesPayload())],
    headers: {
      'accept-encoding': 'gzip',
      'transfer-encoding': 'chunked',
      'x-custom': 'keep',
    },
    vowen: vowenTag,
  })
  const res = makeResponse()

  await dispatchResponsesRequest(req, res, async (tReq, sinkRes) => {
    assert.equal(tReq.method, 'POST')
    assert.equal(tReq.url, '/v1/messages')
    assert.equal(tReq.headers['anthropic-version'], '2023-06-01')
    assert.equal(tReq.headers['content-type'], 'application/json')
    assert.equal(tReq.headers['accept'], 'application/json')
    assert.equal(tReq.headers['transfer-encoding'], undefined)
    assert.equal(tReq.headers['accept-encoding'], undefined)
    assert.equal(tReq.headers['x-custom'], 'keep')
    assert.equal((tReq as { vowen?: unknown }).vowen, vowenTag)

    const sink = sinkRes as unknown as {
      flushHeaders: () => void
      getHeader: (name: string) => unknown
      removeHeader: (name: string) => void
      setHeader: (name: string, val: string) => void
      writeHead: (status: number, headers?: OutgoingHttpHeaders) => void
    } & NodeJS.WritableStream
    sink.setHeader('X-Test', '123')
    assert.equal(sink.getHeader('x-test'), '123')
    sink.removeHeader('x-test')
    assert.equal(sink.getHeader('x-test'), undefined)
    sink.flushHeaders()
    sink.writeHead(200, { 'content-type': 'application/json' })

    const message = JSON.stringify({
      content: [{ text: 'hello back', type: 'text' }],
      role: 'assistant',
      stop_reason: 'end_turn',
      type: 'message',
      usage: { input_tokens: 3, output_tokens: 2 },
    })
    sink.write(message.slice(0, 20))
    sink.write(Buffer.from(message.slice(20)))
    sink.end()
    await finished(sink)
  })

  assert.equal(res.statusCode, 200)
  assert.equal(res.headers['content-type'], 'application/json')
  assert.equal(res.headers['cache-control'], 'no-store')
  assert.equal(res.headers['x-accel-buffering'], undefined)
  const body = res.bodyJson()
  assert.equal(body['status'], 'completed')
  assert.equal(body['model'], 'claude-sonnet-4-6')
})

test('dispatchResponsesRequest streams SSE upstream to streaming client and handles split frames and keepalives', async () => {
  const req = makeRequest({
    body: [JSON.stringify(validResponsesPayload({ stream: true }))],
  })
  const res = makeResponse()

  await dispatchResponsesRequest(req, res, async (tReq, sinkRes) => {
    assert.equal(tReq.headers['accept'], 'text/event-stream')
    const sink = sinkRes as unknown as {
      startResponse: () => void
      writeHead: (status: number, headers?: OutgoingHttpHeaders) => void
    } & NodeJS.WritableStream
    sink.writeHead(200, { 'content-type': 'text/event-stream' })
    const frames = [
      ': keepalive\n\n',
      sseFrame('message_start', {
        message: { usage: { input_tokens: 5 } },
        type: 'message_start',
      }),
      'event: content_block_start\r\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\r\n\r\n',
      sseFrame('content_block_delta', {
        delta: { text: 'hi', type: 'text_delta' },
        index: 0,
        type: 'content_block_delta',
      }),
      sseFrame('content_block_stop', { index: 0, type: 'content_block_stop' }),
      sseFrame('message_delta', {
        delta: { stop_reason: 'end_turn' },
        type: 'message_delta',
        usage: { output_tokens: 1 },
      }),
      sseFrame('message_stop', { type: 'message_stop' }),
    ].join('')
    // Split mid-frame to exercise buffering across chunks
    sink.write(frames.slice(0, 40))
    sink.write(frames.slice(40))
    // Calling startResponse again is a no-op once headersSent is true
    sink.startResponse()
    sink.end()
    await finished(sink)
  })

  assert.equal(res.statusCode, 200)
  assert.equal(res.headers['content-type'], 'text/event-stream; charset=utf-8')
  assert.equal(res.headers['x-accel-buffering'], 'no')
  const text = res.bodyText()
  assert.match(text, /event: response\.created/)
  assert.match(text, /event: response\.output_text\.delta/)
  assert.match(text, /event: response\.completed/)
})

test('dispatchResponsesRequest translates upstream SSE for non-streaming client with completed and incomplete status', async () => {
  for (const [stopReason, expectedStatus] of [
    ['end_turn', 'completed'],
    ['max_tokens', 'incomplete'],
  ] as const) {
    const req = makeRequest({
      body: [JSON.stringify(validResponsesPayload({ stream: false }))],
    })
    const res = makeResponse()

    await dispatchResponsesRequest(req, res, async (_tReq, sinkRes) => {
      const sink = sinkRes as unknown as {
        writeHead: (status: number, headers?: OutgoingHttpHeaders) => void
      } & NodeJS.WritableStream
      sink.writeHead(200, { 'content-type': 'text/event-stream' })
      sink.write(
        sseFrame('message_start', {
          message: { usage: { input_tokens: 1 } },
          type: 'message_start',
        }),
      )
      sink.write(
        sseFrame('message_delta', {
          delta: { stop_reason: stopReason },
          type: 'message_delta',
          usage: { output_tokens: 2 },
        }),
      )
      sink.write(sseFrame('message_stop', { type: 'message_stop' }))
      sink.end()
      await finished(sink)
    })

    assert.equal(res.statusCode, 200)
    assert.equal(res.headers['content-type'], 'application/json')
    assert.equal(res.bodyJson()['status'], expectedStatus)
  }
})

test('dispatchResponsesRequest handles backpressure via drain and close events', async () => {
  // Drain path
  {
    const req = makeRequest({
      body: [JSON.stringify(validResponsesPayload({ stream: true }))],
    })
    const res = makeResponse()
    res.backpressureOnce = true

    await dispatchResponsesRequest(req, res, async (_tReq, sinkRes) => {
      const sink = sinkRes as unknown as {
        writeHead: (status: number, headers?: OutgoingHttpHeaders) => void
      } & NodeJS.WritableStream
      sink.writeHead(200, { 'content-type': 'text/event-stream' })
      sink.write(
        sseFrame('message_start', {
          message: { usage: {} },
          type: 'message_start',
        }),
      )
      queueMicrotask(() => res.emit('drain'))
      sink.write(sseFrame('message_stop', { type: 'message_stop' }))
      sink.end()
      await finished(sink)
    })
    assert.match(res.bodyText(), /response\.completed/)
  }

  // Close path during backpressure
  {
    const req = makeRequest({
      body: [JSON.stringify(validResponsesPayload({ stream: true }))],
    })
    const res = makeResponse()
    res.writeReturnOverride = false

    await dispatchResponsesRequest(req, res, async (_tReq, sinkRes) => {
      const sink = sinkRes as unknown as {
        writeHead: (status: number, headers?: OutgoingHttpHeaders) => void
      } & NodeJS.WritableStream
      sink.writeHead(200, { 'content-type': 'text/event-stream' })
      sink.write(
        sseFrame('message_start', {
          message: { usage: {} },
          type: 'message_start',
        }),
      )
      queueMicrotask(() => res.destroy())
      await finished(sink).catch(() => {})
    })
    assert.equal(res.destroyed, true)
  }
})

test('dispatchResponsesRequest maps upstream HTTP errors including missing credential guidance', async () => {
  // Non-JSON upstream error with omitted headers on writeHead
  {
    const req = makeRequest({ body: [JSON.stringify(validResponsesPayload())] })
    const res = makeResponse()
    await dispatchResponsesRequest(req, res, async (_tReq, sinkRes) => {
      const sink = sinkRes as unknown as {
        statusCode: number
        writeHead: (status: number, headers?: OutgoingHttpHeaders) => void
      } & NodeJS.WritableStream
      sink.writeHead(502)
      sink.end('Bad Gateway')
      await finished(sink)
    })
    assert.equal(res.statusCode, 502)
    assert.equal(
      (res.bodyJson()['error'] as Record<string, unknown>)['message'],
      'The balancer upstream returned HTTP 502.',
    )
  }

  // JSON upstream non-auth error
  {
    const req = makeRequest({ body: [JSON.stringify(validResponsesPayload())] })
    const res = makeResponse()
    await dispatchResponsesRequest(req, res, async (_tReq, sinkRes) => {
      const sink = sinkRes as unknown as {
        writeHead: (status: number, headers?: OutgoingHttpHeaders) => void
      } & NodeJS.WritableStream
      sink.writeHead(429, { 'content-type': 'application/json' })
      sink.end(
        JSON.stringify({
          error: { message: 'rate limited', type: 'rate_limit_error' },
        }),
      )
      await finished(sink)
    })
    assert.equal(res.statusCode, 429)
    assert.equal(
      (res.bodyJson()['error'] as Record<string, unknown>)['message'],
      'The balancer upstream returned HTTP 429.',
    )
  }

  // Missing credential authentication_error rewritten with actionable guidance
  {
    const req = makeRequest({ body: [JSON.stringify(validResponsesPayload())] })
    const res = makeResponse()
    await dispatchResponsesRequest(req, res, async (_tReq, sinkRes) => {
      const sink = sinkRes as unknown as {
        writeHead: (status: number, headers?: OutgoingHttpHeaders) => void
      } & NodeJS.WritableStream
      sink.writeHead(401, { 'content-type': 'application/json' })
      sink.end(
        JSON.stringify({
          error: {
            message: 'ai-balancer has no fireworks-ai credential.',
            type: 'authentication_error',
          },
        }),
      )
      await finished(sink)
    })
    assert.equal(res.statusCode, 401)
    assert.match(
      String((res.bodyJson()['error'] as Record<string, unknown>)['message']),
      /ai-balancer:auth/,
    )
  }
})

test('dispatchResponsesRequest handles upstream stream violations, size limits, handler throws, and premature close', async () => {
  // 1. Upstream exceeds 64MB limit -> write callback fails & returns 502 JSON
  {
    const req = makeRequest({ body: [JSON.stringify(validResponsesPayload())] })
    const res = makeResponse()
    await dispatchResponsesRequest(req, res, async (_tReq, sinkRes) => {
      const sink = sinkRes as unknown as {
        writeHead: (status: number, headers?: OutgoingHttpHeaders) => void
      } & NodeJS.WritableStream
      sink.writeHead(200, { 'content-type': 'application/json' })
      sink.write(Buffer.alloc(64 * 1024 * 1024 + 1))
      await finished(sink).catch(() => {})
    })
    assert.equal(res.statusCode, 502)
    assert.match(
      String((res.bodyJson()['error'] as Record<string, unknown>)['message']),
      /interrupted or invalid/,
    )
  }

  // 2. Upstream stream ends without message_stop after headersSent -> emits response.failed SSE
  {
    const req = makeRequest({
      body: [JSON.stringify(validResponsesPayload({ stream: true }))],
    })
    const res = makeResponse()
    await dispatchResponsesRequest(req, res, async (_tReq, sinkRes) => {
      const sink = sinkRes as unknown as {
        writeHead: (status: number, headers?: OutgoingHttpHeaders) => void
      } & NodeJS.WritableStream
      sink.writeHead(200, { 'content-type': 'text/event-stream' })
      sink.write(
        sseFrame('message_start', {
          message: { usage: {} },
          type: 'message_start',
        }),
      )
      sink.end()
      await finished(sink)
    })
    assert.match(res.bodyText(), /event: response\.failed/)
    assert.match(res.bodyText(), /upstream_error/)
  }

  // 3. Streaming client receives non-SSE response -> final catches and emits 502
  {
    const req = makeRequest({
      body: [JSON.stringify(validResponsesPayload({ stream: true }))],
    })
    const res = makeResponse()
    await dispatchResponsesRequest(req, res, async (_tReq, sinkRes) => {
      const sink = sinkRes as unknown as {
        writeHead: (status: number, headers?: OutgoingHttpHeaders) => void
      } & NodeJS.WritableStream
      sink.writeHead(200, { 'content-type': 'application/json' })
      sink.end(
        JSON.stringify({
          content: [],
          role: 'assistant',
          stop_reason: 'end_turn',
          type: 'message',
        }),
      )
      await finished(sink)
    })
    assert.equal(res.statusCode, 502)
  }

  // 4. Handler throws synchronously/asynchronously -> catch calls failResponse and destroy
  {
    const req = makeRequest({ body: [JSON.stringify(validResponsesPayload())] })
    const res = makeResponse()
    await dispatchResponsesRequest(req, res, async () => {
      throw new Error('handler boom')
    })
    assert.equal(res.statusCode, 502)
    assert.equal(res.writableEnded, true)
  }

  // 5. Non-streaming client when response.headersSent is already true -> failResponse destroys response
  {
    const req = makeRequest({
      body: [JSON.stringify(validResponsesPayload({ stream: false }))],
    })
    const res = makeResponse()
    res.headersSent = true
    await dispatchResponsesRequest(req, res, async () => {
      throw new Error('late boom')
    })
    assert.equal(res.destroyed, true)
  }

  // 6. Sink destroyed prematurely / error emitted, plus finishResponse early return when already failed
  {
    const req = makeRequest({ body: [JSON.stringify(validResponsesPayload())] })
    const res = makeResponse()
    await dispatchResponsesRequest(req, res, async (_tReq, sinkRes) => {
      const sink = sinkRes as unknown as EventEmitter & {
        destroy: () => void
        finishResponse: () => void
        failResponse: () => void
      }
      sink.emit('error', new Error('stream error'))
      // Calling failResponse and finishResponse again after failure are no-ops
      sink.failResponse()
      sink.finishResponse()
      sink.destroy()
    })
    assert.equal(res.statusCode, 502)
  }

  // 7. Sink destroyed before writableFinished without prior error -> close listener calls failResponse
  {
    const req = makeRequest({ body: [JSON.stringify(validResponsesPayload())] })
    const res = makeResponse()
    await dispatchResponsesRequest(req, res, async (tReq, sinkRes) => {
      const sink = sinkRes as unknown as EventEmitter & {
        destroy: () => void
      }
      sink.destroy()
      assert.equal(tReq.destroyed, true)
    })
    assert.equal(res.statusCode, 502)
  }
})
