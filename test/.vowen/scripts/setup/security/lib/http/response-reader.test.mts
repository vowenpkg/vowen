import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import test from 'node:test'
import { brotliCompressSync, gzipSync } from 'node:zlib'

import {
  decodeBody,
  readIncomingResponse,
} from '../../../../../../../.vowen/scripts/setup/security/lib/http/response-reader.mts'

import type { IncomingResponse } from '../../../../../../../packages/pasta/src/http-request/request-types.mts'

function makeIncomingResponse(
  chunks: Buffer[],
  opts: {
    headers?: Record<string, string | string[]> | undefined
    statusCode?: number | undefined
    statusMessage?: string | undefined
  } = {},
): IncomingResponse {
  const stream = Readable.from(chunks)
  return Object.assign(stream, {
    headers: opts.headers ?? {},
    statusCode: opts.statusCode,
    statusMessage: opts.statusMessage,
  }) as unknown as IncomingResponse
}

test('decodeBody returns body unchanged when contentEncoding is missing or body is empty', async () => {
  const payload = Buffer.from('hello', 'utf8')
  assert.equal(await decodeBody(payload, undefined), payload)
  assert.equal(await decodeBody(payload, ''), payload)

  const empty = Buffer.alloc(0)
  assert.equal(await decodeBody(empty, 'gzip'), empty)
})

test('decodeBody decompresses gzip and br encodings (string and array headers)', async () => {
  const original = Buffer.from('compressed payload content', 'utf8')
  const gzipped = gzipSync(original)
  const brotli = brotliCompressSync(original)

  const fromGzip = await decodeBody(gzipped, 'gzip')
  assert.deepEqual(fromGzip, original)

  const fromGzipArrayUpper = await decodeBody(gzipped, ['  GZIP  '])
  assert.deepEqual(fromGzipArrayUpper, original)

  const fromBr = await decodeBody(brotli, 'br')
  assert.deepEqual(fromBr, original)
})

test('decodeBody returns body unchanged for identity or unrecognized encodings', async () => {
  const payload = Buffer.from('plain data', 'utf8')

  assert.equal(await decodeBody(payload, 'identity'), payload)
  assert.equal(await decodeBody(payload, 'deflate'), payload)
  assert.equal(await decodeBody(payload, 'gzip, br'), payload)
})

test('readIncomingResponse buffers chunks and exposes fetch-like accessors', async () => {
  const msg = makeIncomingResponse(
    [Buffer.from('{"ok":', 'utf8'), Buffer.from('true}', 'utf8')],
    {
      headers: { 'content-type': 'application/json' },
      statusCode: 201,
      statusMessage: 'Created',
    },
  )

  const response = await readIncomingResponse(msg)
  assert.equal(response.status, 201)
  assert.equal(response.statusText, 'Created')
  assert.equal(response.ok, true)
  assert.equal(response.rawResponse, msg)
  assert.deepEqual(response.headers, { 'content-type': 'application/json' })
  assert.equal(response.text(), '{"ok":true}')
  assert.deepEqual(response.json<{ ok: boolean }>(), { ok: true })
  assert.deepEqual(
    Buffer.from(response.arrayBuffer()).toString('utf8'),
    '{"ok":true}',
  )
  assert.equal(response.body.toString('utf8'), '{"ok":true}')
})

test('readIncomingResponse decompresses gzip body and handles non-2xx / missing status', async () => {
  const compressed = gzipSync(Buffer.from('hello gzip', 'utf8'))
  const gzipMsg = makeIncomingResponse([compressed], {
    headers: { 'content-encoding': 'gzip' },
    statusCode: 404,
    statusMessage: 'Not Found',
  })

  const gzipResponse = await readIncomingResponse(gzipMsg)
  assert.equal(gzipResponse.status, 404)
  assert.equal(gzipResponse.statusText, 'Not Found')
  assert.equal(gzipResponse.ok, false)
  assert.equal(gzipResponse.text(), 'hello gzip')

  const missingStatusMsg = makeIncomingResponse([Buffer.from('empty')], {
    headers: {},
  })
  const missingStatusRes = await readIncomingResponse(missingStatusMsg)
  assert.equal(missingStatusRes.status, 0)
  assert.equal(missingStatusRes.statusText, '')
  assert.equal(missingStatusRes.ok, false)
})
