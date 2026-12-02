import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import https from 'node:https'
import { PassThrough, Readable } from 'node:stream'
import { describe, it, mock } from 'node:test'

import {
  ANTHROPIC_HOST,
  ANTHROPIC_UPSTREAM,
  DEFAULT_MAX_BODY_BYTES,
  DEFAULT_PORT,
  HEALTH_PATH,
  OPENAI_CHAT_PATHS,
  PRIMARY_PROVIDER,
  PROVIDER_MESSAGES_PATHS,
  PROVIDER_UPSTREAMS,
  UPSTREAM_HOP_ENV,
  UPSTREAM_STALL_TIMEOUT_MS,
  agentForUpstream,
  discoverUpstream,
  odaiUpstream,
  parseUpstreamHop,
  providerWireModelId,
  readBody,
  requestForUpstream,
  sendUpstreamResponse,
  transformBodyIfImage,
  upstreamHostHeader,
} from '../../../../../.vowen/scripts/ai/balancer/transport.mts'
import { BLOCKED_PROVIDER_MESSAGE } from '../../../../../.vowen/scripts/ai/balancer/provider-policy.mts'
import { UNKNOWN_PROVIDER } from '../../../../../.vowen/scripts/ai/balancer/errors.mts'
import {
  PROVIDER_ANTHROPIC,
  PROVIDER_FIREWORKS,
  PROVIDER_ODAI,
  PROVIDER_OPENAI,
  PROVIDER_SYNTHETIC,
} from '../../../../../.vowen/scripts/spend/offload.mts'
import { PROVIDER_COPILOT } from '../../../../../.vowen/scripts/ai/balancer/copilot/rungs.mts'
import {
  PROVIDER_OPENCODE_GO,
  PROVIDER_OPENCODE_ZEN,
} from '../../../../../.vowen/scripts/ai/balancer/opencode-rungs.mts'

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

function makeFakeResponse(): FakeServerResponse & ServerResponse {
  return new FakeServerResponse() as unknown as FakeServerResponse &
    ServerResponse
}

function makeUpstreamStream(options?: {
  statusCode?: number | undefined
  headers?: IncomingMessage['headers']
}): PassThrough & IncomingMessage {
  const stream = new PassThrough() as PassThrough & IncomingMessage
  stream.statusCode = options?.statusCode
  stream.headers = options?.headers ?? {}
  return stream
}

function makeEmitterRequest(): EventEmitter & IncomingMessage {
  return new EventEmitter() as EventEmitter & IncomingMessage
}

describe('transport constants and upstream maps', () => {
  it('exports expected balancer transport defaults and provider maps', () => {
    assert.equal(DEFAULT_PORT, 7778)
    assert.equal(ANTHROPIC_HOST, 'api.anthropic.com')
    assert.equal(HEALTH_PATH, '/health')
    assert.deepEqual(ANTHROPIC_UPSTREAM, {
      host: 'api.anthropic.com',
      port: 443,
    })
    assert.equal(UPSTREAM_HOP_ENV, 'AI_BALANCER_UPSTREAM_HOP')
    assert.equal(UPSTREAM_STALL_TIMEOUT_MS, 600_000)
    assert.equal(DEFAULT_MAX_BODY_BYTES, 67_108_864)
    assert.equal(typeof PRIMARY_PROVIDER, 'string')
    assert.ok(PROVIDER_UPSTREAMS[PROVIDER_ANTHROPIC])
    assert.ok(PROVIDER_UPSTREAMS[PROVIDER_FIREWORKS])
    assert.ok(PROVIDER_UPSTREAMS[PROVIDER_ODAI])
    assert.ok(PROVIDER_UPSTREAMS[PROVIDER_OPENAI])
    assert.ok(PROVIDER_UPSTREAMS[PROVIDER_SYNTHETIC])
    assert.ok(PROVIDER_UPSTREAMS[PROVIDER_COPILOT])
    assert.ok(PROVIDER_UPSTREAMS[PROVIDER_OPENCODE_GO])
    assert.ok(PROVIDER_UPSTREAMS[PROVIDER_OPENCODE_ZEN])
    assert.equal(
      OPENAI_CHAT_PATHS[PROVIDER_FIREWORKS],
      '/inference/v1/chat/completions',
    )
    assert.equal(
      PROVIDER_MESSAGES_PATHS[PROVIDER_FIREWORKS],
      '/inference/v1/messages',
    )
  })
})

describe('parseUpstreamHop', () => {
  it('returns undefined for absent, blank, or malformed values', () => {
    const invalid = [
      undefined,
      '',
      '   ',
      'abc',
      'localhost:',
      'localhost:80x',
      'localhost:-1',
      ':8080',
      '0',
      'localhost:0',
      '65536',
      'localhost:65536',
      'kimi:8080',
      'api.moonshot.ai:8080',
    ]
    for (const raw of invalid) {
      assert.equal(
        parseUpstreamHop(raw),
        undefined,
        `expected undefined for ${String(raw)}`,
      )
    }
  })

  it('parses bare ports as localhost and explicit host:port pairs', () => {
    assert.deepEqual(parseUpstreamHop('8080'), {
      host: 'localhost',
      port: 8080,
    })
    assert.deepEqual(parseUpstreamHop('  9001  '), {
      host: 'localhost',
      port: 9001,
    })
    assert.deepEqual(parseUpstreamHop('127.0.0.1:7779'), {
      host: '127.0.0.1',
      port: 7779,
    })
    assert.deepEqual(parseUpstreamHop('[::1]:65535'), {
      host: '[::1]',
      port: 65_535,
    })
  })
})

describe('discoverUpstream', () => {
  it('returns the configured hop when it answers the probe', async () => {
    const seen: Array<{ host: string; port: number }> = []
    const upstream = await discoverUpstream(
      async candidate => {
        seen.push(candidate)
        return true
      },
      { [UPSTREAM_HOP_ENV]: '127.0.0.1:8123' },
    )
    assert.deepEqual(upstream, { host: '127.0.0.1', port: 8123 })
    assert.deepEqual(seen, [{ host: '127.0.0.1', port: 8123 }])
  })

  it('falls back to ANTHROPIC_UPSTREAM when the hop fails or is absent', async () => {
    const dead = await discoverUpstream(async () => false, {
      [UPSTREAM_HOP_ENV]: '8124',
    })
    assert.deepEqual(dead, ANTHROPIC_UPSTREAM)

    let called = false
    const absent = await discoverUpstream(async () => {
      called = true
      return true
    }, {})
    assert.deepEqual(absent, ANTHROPIC_UPSTREAM)
    assert.equal(called, false)
  })

  it('defaults env to process.env when omitted', async t => {
    const prev = process.env[UPSTREAM_HOP_ENV]
    delete process.env[UPSTREAM_HOP_ENV]
    t.after(() => {
      if (prev === undefined) {
        delete process.env[UPSTREAM_HOP_ENV]
      } else {
        process.env[UPSTREAM_HOP_ENV] = prev
      }
    })
    const upstream = await discoverUpstream(async () => true)
    assert.deepEqual(upstream, ANTHROPIC_UPSTREAM)
  })
})

describe('providerWireModelId', () => {
  it('strips the primary provider prefix and passes bare ids through', () => {
    assert.equal(
      providerWireModelId(
        'fireworks-ai/accounts/fireworks/models/deepseek-v3',
        PROVIDER_FIREWORKS,
      ),
      'accounts/fireworks/models/deepseek-v3',
    )
    assert.equal(providerWireModelId('qwen3', PROVIDER_ODAI), 'qwen3')
  })

  it('throws on blocked models or blocked providers', () => {
    assert.throws(
      () => providerWireModelId('kimi-k2', PROVIDER_FIREWORKS),
      (err: unknown) =>
        err instanceof Error && err.message === BLOCKED_PROVIDER_MESSAGE,
    )
  })
})

describe('odaiUpstream', () => {
  it('extracts host and port from ODAI_LLAMA_URL with 8080 fallback', () => {
    assert.deepEqual(odaiUpstream({}), { host: '127.0.0.1', port: 8080 })
    assert.deepEqual(
      odaiUpstream({ ODAI_LLAMA_URL: 'http://127.0.0.1:9292' }),
      { host: '127.0.0.1', port: 9292 },
    )
    assert.deepEqual(odaiUpstream({ ODAI_LLAMA_URL: 'http://localhost' }), {
      host: 'localhost',
      port: 8080,
    })
  })
})

describe('agentForUpstream, requestForUpstream, upstreamHostHeader', () => {
  it('creates and caches http/https keepAlive agents and rejects blocked hosts', () => {
    assert.throws(
      () => agentForUpstream({ host: 'api.moonshot.ai', port: 443 }),
      (err: unknown) =>
        err instanceof Error && err.message === BLOCKED_PROVIDER_MESSAGE,
    )

    const tls1 = agentForUpstream({ host: 'example.com', port: 443 })
    const tls2 = agentForUpstream({ host: 'example.com', port: 443 })
    assert.ok(tls1 instanceof https.Agent)
    assert.equal(tls1, tls2)

    const plain1 = agentForUpstream({ host: '127.0.0.1', port: 18_080 })
    const plain2 = agentForUpstream({ host: '127.0.0.1', port: 18_080 })
    assert.ok(plain1 instanceof http.Agent)
    assert.equal(plain1, plain2)
  })

  it('selects https.request for port 443 and http.request otherwise', () => {
    assert.throws(
      () => requestForUpstream({ host: 'kimi.ai', port: 443 }),
      (err: unknown) =>
        err instanceof Error && err.message === BLOCKED_PROVIDER_MESSAGE,
    )
    assert.equal(
      requestForUpstream({ host: 'api.anthropic.com', port: 443 }),
      https.request,
    )
    assert.equal(
      requestForUpstream({ host: '127.0.0.1', port: 8081 }),
      http.request,
    )
  })

  it('omits port 443 in Host header and keeps explicit non-443 ports', () => {
    assert.equal(
      upstreamHostHeader({ host: 'api.anthropic.com', port: 443 }),
      'api.anthropic.com',
    )
    assert.equal(
      upstreamHostHeader({ host: '127.0.0.1', port: 8081 }),
      '127.0.0.1:8081',
    )
  })
})

describe('sendUpstreamResponse', () => {
  it('passes through untranslated responses with default 502 status when missing', async () => {
    const upstreamRes = makeUpstreamStream({
      headers: { 'x-test': '1' },
      statusCode: undefined,
    })
    const res = makeFakeResponse()

    sendUpstreamResponse(upstreamRes, res)
    upstreamRes.end('raw-body')

    await new Promise<void>(resolve => {
      res.on('finish', resolve)
    })

    assert.equal(res.statusCode, 502)
    assert.equal(res.headers['x-test'], '1')
    assert.equal(res.bodyText(), 'raw-body')
  })

  it('watches tail chunks for usage on 2xx responses and ignores errors/invalid lines', async () => {
    const seen: Array<Record<string, unknown>> = []
    const upstreamRes = makeUpstreamStream({ statusCode: 200 })
    const res = makeFakeResponse()

    sendUpstreamResponse(upstreamRes, res, {
      onUsage: parsed => seen.push(parsed),
      translate: false,
    })

    // Exceed USAGE_TAIL_BYTES (8192) before valid usage SSE frame; place
    // invalid JSON with "usage" after the valid one so .toReversed() hits catch
    upstreamRes.write('x'.repeat(9000))
    upstreamRes.write('\ndata: {"choices":[]}\n')
    upstreamRes.write(
      'data: {"id":"1","usage":{"prompt_tokens":10,"completion_tokens":5}}\n',
    )
    upstreamRes.write('data: {"usage": invalid-json}\n')
    upstreamRes.write('not-json-line\n')
    upstreamRes.write('data: [DONE]\n')
    upstreamRes.end()

    await new Promise<void>(resolve => {
      res.on('finish', resolve)
    })

    assert.equal(seen.length, 1)
    assert.deepEqual(seen[0]?.['usage'], {
      completion_tokens: 5,
      prompt_tokens: 10,
    })
  })

  it('does not invoke onUsage when response has no usage frame or non-2xx status', async () => {
    const seen: Array<Record<string, unknown>> = []
    const upstream200 = makeUpstreamStream({ statusCode: 200 })
    const res200 = makeFakeResponse()
    sendUpstreamResponse(upstream200, res200, {
      onUsage: parsed => seen.push(parsed),
    })
    upstream200.end('{"hello":"world"}')
    await new Promise<void>(resolve => {
      res200.on('finish', resolve)
    })

    const upstream500 = makeUpstreamStream({ statusCode: 500 })
    const res500 = makeFakeResponse()
    sendUpstreamResponse(upstream500, res500, {
      onUsage: parsed => seen.push(parsed),
    })
    upstream500.end('{"usage":{"prompt_tokens":1}}')
    await new Promise<void>(resolve => {
      res500.on('finish', resolve)
    })

    assert.equal(seen.length, 0)
  })

  it('translates 2xx streamed OpenAI SSE responses and handles stream errors', async () => {
    const upstreamRes = makeUpstreamStream({ statusCode: 200 })
    const res = makeFakeResponse()

    sendUpstreamResponse(upstreamRes, res, {
      requestedModel: 'claude-sonnet-4-5',
      streamed: true,
      translate: true,
    })

    assert.equal(res.statusCode, 200)
    assert.equal(res.headers['content-type'], 'text/event-stream')
    assert.equal(res.headers['cache-control'], 'no-cache')

    upstreamRes.write(
      'data: {"id":"c1","choices":[{"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\n',
    )
    upstreamRes.end('data: [DONE]\n\n')

    await new Promise<void>(resolve => {
      res.on('finish', resolve)
    })

    const body = res.bodyText()
    assert.ok(body.includes('event: message_start'))
    assert.ok(body.includes('"model":"claude-sonnet-4-5"'))
    assert.ok(body.includes('event: message_stop'))
  })

  it('destroys translator on upstream error and destroys response on translator error during SSE', () => {
    const upstream1 = makeUpstreamStream({ statusCode: 200 })
    const res1 = makeFakeResponse()
    let capturedTranslator1: PassThrough | undefined
    const origPipe1 = upstream1.pipe.bind(upstream1)
    upstream1.pipe = ((dest: NodeJS.WritableStream) => {
      capturedTranslator1 = dest as PassThrough
      return origPipe1(dest)
    }) as typeof upstream1.pipe

    sendUpstreamResponse(upstream1, res1, {
      streamed: true,
      translate: true,
    })
    assert.ok(capturedTranslator1)
    upstream1.emit('error', new Error('upstream reset'))
    assert.equal(capturedTranslator1.destroyed, true)

    const upstream2 = makeUpstreamStream({ statusCode: 200 })
    const res2 = makeFakeResponse()
    let capturedTranslator2: PassThrough | undefined
    const origPipe2 = upstream2.pipe.bind(upstream2)
    upstream2.pipe = ((dest: NodeJS.WritableStream) => {
      capturedTranslator2 = dest as PassThrough
      return origPipe2(dest)
    }) as typeof upstream2.pipe

    sendUpstreamResponse(upstream2, res2, {
      streamed: true,
      translate: true,
    })
    assert.ok(capturedTranslator2)
    capturedTranslator2.emit('error', new Error('translator broke'))
    assert.equal(res2.destroyed, true)
  })

  it('translates buffered 2xx OpenAI completion and passes through non-completion JSON or invalid JSON', async () => {
    const upstream = makeUpstreamStream({ statusCode: 200 })
    const res = makeFakeResponse()
    sendUpstreamResponse(upstream, res, {
      requestedModel: 'claude-sonnet-4-5',
      translate: true,
    })
    upstream.end(
      JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { content: 'hello' } }],
        id: 'cmpl_1',
        object: 'chat.completion',
        usage: { completion_tokens: 2, prompt_tokens: 3 },
      }),
    )
    await new Promise<void>(resolve => {
      res.on('finish', resolve)
    })
    assert.equal(res.statusCode, 200)
    assert.equal(res.headers['content-type'], 'application/json')
    const translated = res.bodyJson()
    assert.equal(translated['type'], 'message')
    assert.equal(translated['model'], 'claude-sonnet-4-5')

    // Invalid JSON falls back to raw pass-through with upstream headers
    const upstreamRaw = makeUpstreamStream({
      headers: { 'content-type': 'text/plain' },
      statusCode: 200,
    })
    const resRaw = makeFakeResponse()
    sendUpstreamResponse(upstreamRaw, resRaw, { translate: true })
    upstreamRaw.end('not-json')
    await new Promise<void>(resolve => {
      resRaw.on('finish', resolve)
    })
    assert.equal(resRaw.statusCode, 200)
    assert.equal(resRaw.headers['content-type'], 'text/plain')
    assert.equal(resRaw.bodyText(), 'not-json')
  })

  it('translates non-2xx OpenAI errors and handles buffered mid-response errors', async () => {
    const upstreamErr = makeUpstreamStream({ statusCode: 429 })
    const resErr = makeFakeResponse()
    sendUpstreamResponse(upstreamErr, resErr, { translate: true })
    upstreamErr.end(
      JSON.stringify({
        error: { code: 'rate_limit_exceeded', message: 'slow down' },
      }),
    )
    await new Promise<void>(resolve => {
      resErr.on('finish', resolve)
    })
    assert.equal(resErr.statusCode, 429)
    assert.deepEqual(resErr.bodyJson(), {
      error: { message: 'slow down', type: 'rate_limit_error' },
      type: 'error',
    })

    // Upstream error before headers sent -> 502 Anthropic error envelope (default provider)
    const upstreamMid1 = makeUpstreamStream({ statusCode: 200 })
    const resMid1 = makeFakeResponse()
    sendUpstreamResponse(upstreamMid1, resMid1, { translate: true })
    upstreamMid1.emit('error', new Error('socket hangup'))
    assert.equal(resMid1.statusCode, 502)
    assert.equal(resMid1.headers['content-type'], 'application/json')
    const envelope1 = resMid1.bodyJson() as {
      error: { message: string; type: string }
      type: string
    }
    assert.equal(envelope1.type, 'error')
    assert.ok(envelope1.error.message.includes(UNKNOWN_PROVIDER))

    // Upstream error with named provider and headers already sent -> res.destroy()
    const upstreamMid2 = makeUpstreamStream({ statusCode: 200 })
    const resMid2 = makeFakeResponse()
    sendUpstreamResponse(upstreamMid2, resMid2, {
      provider: PROVIDER_FIREWORKS,
      translate: true,
    })
    resMid2.headersSent = true
    upstreamMid2.emit('error', new Error('socket hangup'))
    assert.equal(resMid2.destroyed, true)
  })
})

describe('readBody', () => {
  it('reads streamed chunks into a single Buffer', async () => {
    const req = Readable.from([
      Buffer.from('hello '),
      Buffer.from('world'),
    ]) as IncomingMessage
    const body = await readBody(req)
    assert.deepEqual(body, Buffer.from('hello world'))
  })

  it('resolves undefined when body exceeds maxBytes and keeps draining without throwing', async () => {
    const req = makeEmitterRequest()
    const promise = readBody(req, { maxBytes: 5 })

    req.emit('data', Buffer.from('abc'))
    req.emit('data', Buffer.from('def'))
    req.emit('data', Buffer.from('ghi'))
    req.emit('end')

    assert.equal(await promise, undefined)
  })

  it('resolves accumulated chunks if the request emits an error', async () => {
    const req = makeEmitterRequest()
    const promise = readBody(req)

    req.emit('data', Buffer.from('partial'))
    req.emit('error', new Error('aborted'))

    assert.deepEqual(await promise, Buffer.from('partial'))
  })
})

describe('transformBodyIfImage', () => {
  it('returns the original buffer unchanged for non-JSON or text-only bodies', async () => {
    const nonJson = Buffer.from('{bad json')
    const r1 = await transformBodyIfImage(nonJson, async () => 'unused')
    assert.equal(r1.transformed, false)
    assert.equal(r1.body, nonJson)

    const textOnly = Buffer.from(
      JSON.stringify({ messages: [{ content: 'hi', role: 'user' }] }),
    )
    const r2 = await transformBodyIfImage(textOnly, async () => 'unused')
    assert.equal(r2.transformed, false)
    assert.equal(r2.body, textOnly)
  })

  it('replaces base64 images with assessor output when assess succeeds', async () => {
    const input = Buffer.from(
      JSON.stringify({
        messages: [
          {
            content: [
              {
                source: {
                  data: 'AQID',
                  media_type: 'image/png',
                  type: 'base64',
                },
                type: 'image',
              },
            ],
            role: 'user',
          },
        ],
      }),
    )

    const result = await transformBodyIfImage(
      input,
      async () => 'A small PNG test icon.',
    )
    assert.equal(result.transformed, true)
    const parsed = JSON.parse(result.body.toString('utf8')) as {
      messages: Array<{ content: Array<{ text: string; type: string }> }>
    }
    assert.equal(parsed.messages[0]?.content[0]?.type, 'text')
    assert.ok(
      parsed.messages[0]?.content[0]?.text.includes('A small PNG test icon.'),
    )
  })

  it('substitutes a labelled placeholder and warns when assess throws', async t => {
    const stderrMock = mock.method(process.stderr, 'write', () => true)
    t.after(() => stderrMock.mock.restore())

    const input = Buffer.from(
      JSON.stringify({
        messages: [
          {
            content: [
              {
                source: {
                  data: 'AQID',
                  media_type: 'image/jpeg',
                  type: 'base64',
                },
                type: 'image',
              },
            ],
            role: 'user',
          },
        ],
      }),
    )

    const result = await transformBodyIfImage(input, async () => {
      throw new Error('vision backend offline')
    })
    assert.equal(result.transformed, true)
    const parsed = JSON.parse(result.body.toString('utf8')) as {
      messages: Array<{ content: Array<{ text: string; type: string }> }>
    }
    assert.equal(parsed.messages[0]?.content[0]?.type, 'text')
    assert.ok(
      parsed.messages[0]?.content[0]?.text.includes('vision backend offline'),
    )
    assert.ok(stderrMock.mock.callCount() >= 1)
  })
})
