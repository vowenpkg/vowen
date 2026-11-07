import { Readable, Writable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'

import {
  ResponsesInputError,
  responsesRecord,
  translateResponsesRequest,
} from './responses-request.mts'
import { responsesError, ResponsesOutput } from './responses-output.mts'

import type {
  IncomingMessage,
  OutgoingHttpHeaders,
  ServerResponse,
} from 'node:http'
import type { ResponsesTranslation } from './responses-request.mts'

export type ResponsesDispatchConfig = {
  maxBodyBytes?: number | undefined
}
export type ResponsesRequestHandler = (
  request: IncomingMessage,
  response: ServerResponse,
) => void | Promise<void>

function sendInputError(response: ServerResponse, error: unknown): void {
  const known = error instanceof ResponsesInputError
  response.writeHead(known ? error.status : 400, {
    'content-type': 'application/json',
  })
  response.end(
    JSON.stringify(
      responsesError(known ? error.message : 'Malformed Responses request.', {
        code: 'invalid_request_error',
      }),
    ),
  )
}

class ResponsesResponseSink extends Writable {
  readonly response: ServerResponse
  readonly output: ResponsesOutput
  readonly decoder = new StringDecoder('utf8')
  readonly headers: OutgoingHttpHeaders = {}
  statusCode = 200
  headersSent = false
  buffered = ''
  received = 0
  upstreamStream = false
  failed = false

  constructor(response: ServerResponse, translation: ResponsesTranslation) {
    super({
      final: callback => {
        try {
          this.finishResponse()
          callback()
        } catch {
          this.failResponse()
          callback()
        }
      },
      write: (chunk: Buffer | string, encoding, callback) => {
        try {
          const converted = this.consumeChunk(
            typeof chunk === 'string' ? Buffer.from(chunk, encoding) : chunk,
          )
          if (converted && !response.write(converted)) {
            const settled = () => {
              response.off('drain', settled)
              response.off('close', settled)
              callback()
            }
            response.once('drain', settled)
            response.once('close', settled)
          } else {
            callback()
          }
        } catch {
          this.failResponse()
          callback(new Error('Invalid upstream Responses translation.'))
        }
      },
    })
    this.response = response
    this.output = new ResponsesOutput(translation)
    this.on('error', () => this.failResponse())
    this.once('close', () => {
      if (!this.writableFinished) {
        this.failResponse()
      }
    })
    response.once('close', () => this.destroy())
  }

  setHeader(name: string, value: string | number | readonly string[]): this {
    this.headers[name.toLowerCase()] = value as string | number | string[]
    return this
  }

  getHeader(name: string): string | number | string[] | undefined {
    return this.headers[name.toLowerCase()]
  }

  removeHeader(name: string): void {
    delete this.headers[name.toLowerCase()]
  }

  writeHead(status: number, headers?: OutgoingHttpHeaders | undefined): this {
    this.statusCode = status
    Object.assign(this.headers, headers)
    this.upstreamStream = String(this.headers['content-type'] ?? '').includes(
      'text/event-stream',
    )
    this.headersSent = true
    return this
  }

  flushHeaders(): void {
    this.headersSent = true
  }

  startResponse(): void {
    if (this.response.headersSent) {
      return
    }
    const streaming =
      this.output.translation.stream &&
      this.statusCode >= 200 &&
      this.statusCode < 300
    this.response.writeHead(this.statusCode, {
      'cache-control': 'no-store',
      'content-type': streaming
        ? 'text/event-stream; charset=utf-8'
        : 'application/json',
      ...(streaming ? { 'x-accel-buffering': 'no' } : {}),
    })
  }

  consumeChunk(chunk: Buffer): string {
    this.received += chunk.length
    if (this.received > 64 * 1024 * 1024) {
      throw new Error('Upstream response exceeds the adapter limit.')
    }
    this.buffered += this.decoder.write(chunk)
    if (
      this.statusCode < 200 ||
      this.statusCode >= 300 ||
      !this.upstreamStream
    ) {
      return ''
    }
    this.startResponse()
    let converted = ''
    while (true) {
      const match = /\r?\n\r?\n/.exec(this.buffered)
      if (!match || match.index === undefined) {
        break
      }
      const frame = this.buffered.slice(0, match.index)
      this.buffered = this.buffered.slice(match.index + match[0].length)
      const data = frame
        .split(/\r?\n/)
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trimStart())
        .join('\n')
      if (data) {
        converted += this.output.consume(JSON.parse(data))
      }
    }
    return this.output.translation.stream ? converted : ''
  }

  finishResponse(): void {
    this.buffered += this.decoder.end()
    if (this.failed || this.response.destroyed) {
      return
    }
    if (this.statusCode < 200 || this.statusCode >= 300) {
      this.startResponse()
      let message = `The balancer upstream returned HTTP ${this.statusCode}.`
      try {
        const error = responsesRecord(
          responsesRecord(JSON.parse(this.buffered))['error'],
        )
        if (
          error['type'] === 'authentication_error' &&
          typeof error['message'] === 'string' &&
          error['message'].startsWith('ai-balancer has no ')
        ) {
          message =
            'The balancer has no provider credential. Run pnpm run ai-balancer:auth, then pnpm run ai-balancer:refresh.'
        }
      } catch {
        message = `The balancer upstream returned HTTP ${this.statusCode}.`
      }
      this.response.end(JSON.stringify(responsesError(message)))
      return
    }
    if (this.upstreamStream) {
      if (this.buffered.trim() || !this.output.completed) {
        throw new Error('Upstream stream ended without message_stop.')
      }
      this.startResponse()
      this.response.end(
        this.output.translation.stream
          ? undefined
          : JSON.stringify(
              this.output.response(
                this.output.stopReason === 'max_tokens'
                  ? 'incomplete'
                  : 'completed',
              ),
            ),
      )
      return
    }
    const result = this.output.buffered(JSON.parse(this.buffered))
    if (this.output.translation.stream) {
      throw new Error('Upstream did not return the requested event stream.')
    }
    this.startResponse()
    this.response.end(JSON.stringify(result))
  }

  failResponse(): void {
    if (this.failed || this.response.destroyed || this.response.writableEnded) {
      return
    }
    this.failed = true
    if (this.response.headersSent) {
      if (this.output.translation.stream) {
        const response = this.output.response('failed')
        response['error'] = {
          code: 'upstream_error',
          message: 'The upstream response was interrupted or invalid.',
        }
        this.response.end(this.output.event('response.failed', { response }))
      } else {
        this.response.destroy()
      }
    } else {
      this.response.writeHead(502, { 'content-type': 'application/json' })
      this.response.end(
        JSON.stringify(
          responsesError('The upstream response was interrupted or invalid.'),
        ),
      )
    }
  }
}

async function readResponsesRequest(
  request: IncomingMessage,
  maxBytes: number,
): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += bytes.length
    if (size > maxBytes) {
      request.resume()
      throw new ResponsesInputError(
        'Responses request body exceeds the balancer limit.',
        413,
      )
    }
    chunks.push(bytes)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export async function dispatchResponsesRequest(
  request: IncomingMessage,
  response: ServerResponse,
  handler: ResponsesRequestHandler,
  options: ResponsesDispatchConfig = {},
): Promise<void> {
  const path = new URL(request.url ?? '/', 'http://localhost').pathname
  if (path !== '/responses' && path !== '/v1/responses') {
    await handler(request, response)
    return
  }
  if (request.method !== 'POST') {
    sendInputError(
      response,
      new ResponsesInputError('Responses requests require POST.', 405),
    )
    return
  }
  let translation: ResponsesTranslation
  try {
    if (
      request.headers['content-encoding'] &&
      request.headers['content-encoding'] !== 'identity'
    ) {
      throw new ResponsesInputError(
        'Compressed Responses request bodies are not supported.',
        415,
      )
    }
    translation = translateResponsesRequest(
      await readResponsesRequest(
        request,
        options.maxBodyBytes ?? 32 * 1024 * 1024,
      ),
    )
  } catch (error) {
    if (!response.destroyed) {
      sendInputError(response, error)
    }
    return
  }
  if (response.destroyed) {
    return
  }
  const body = Buffer.from(JSON.stringify(translation.body))
  const translatedRequest = Readable.from([body]) as IncomingMessage
  translatedRequest.headers = {
    ...request.headers,
    'anthropic-version': '2023-06-01',
    'content-length': String(body.length),
    'content-type': 'application/json',
  }
  delete translatedRequest.headers['transfer-encoding']
  delete translatedRequest.headers['accept-encoding']
  translatedRequest.headers['accept'] = translation.stream
    ? 'text/event-stream'
    : 'application/json'
  translatedRequest.method = 'POST'
  translatedRequest.url = '/v1/messages'
  translatedRequest.vowen = request.vowen
  const sink = new ResponsesResponseSink(response, translation)
  sink.once('close', () => translatedRequest.destroy())
  try {
    await handler(translatedRequest, sink as unknown as ServerResponse)
  } catch {
    sink.failResponse()
    sink.destroy()
  }
}
