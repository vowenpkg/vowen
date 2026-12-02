import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { describe, it } from 'node:test'

import {
  decodeFireworksFields,
  fireworksField,
  fireworksRpc,
  fireworksSignal,
  fireworksString,
  readFireworksResponse,
} from '../../../../../.vowen/scripts/ai/fireworks/rpc.mts'

function encodeVarint(value: number): Buffer {
  const bytes: number[] = []
  let remaining = value
  do {
    const byte = remaining % 128
    remaining = Math.floor(remaining / 128)
    bytes.push(byte + (remaining ? 128 : 0))
  } while (remaining)
  return Buffer.from(bytes)
}

function grpcFrame(flag: number, payload: Buffer): Buffer {
  const header = Buffer.alloc(5)
  header[0] = flag
  header.writeUInt32BE(payload.length, 1)
  return Buffer.concat([header, payload])
}

function streamFromChunks(
  chunks: Array<Uint8Array | Error>,
): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const item of chunks) {
        if (item instanceof Error) {
          controller.error(item)
          return
        }
        controller.enqueue(item)
      }
      controller.close()
    },
  })
}

describe('fireworks-rpc', () => {
  describe('fireworksSignal', () => {
    it('returns a timeout signal with or without a parent signal', () => {
      const standalone = fireworksSignal()
      assert.equal(standalone.aborted, false)

      const controller = new AbortController()
      const linked = fireworksSignal({ signal: controller.signal })
      assert.equal(linked.aborted, false)
      controller.abort()
      assert.equal(linked.aborted, true)
    })
  })

  describe('readFireworksResponse', () => {
    it('concatenates response body chunks and handles empty bodies', async () => {
      const noBody = new Response(null, { status: 200 })
      assert.deepEqual(await readFireworksResponse(noBody), Buffer.alloc(0))

      const stream = streamFromChunks([
        Buffer.from('hello '),
        Buffer.from('world'),
      ])
      const chunked = new Response(stream, {
        status: 200,
        headers: { 'content-length': '11' },
      })
      assert.equal(
        (await readFireworksResponse(chunked)).toString('utf8'),
        'hello world',
      )
    })

    it('rejects invalid or oversized content-length headers and cancels body', async () => {
      let cancelled = 0
      const fakeResponse = {
        headers: new Headers({ 'content-length': 'abc' }),
        body: {
          cancel: async () => {
            cancelled += 1
          },
        },
      } as unknown as Response

      await assert.rejects(
        () => readFireworksResponse(fakeResponse),
        /oversized response/,
      )
      assert.equal(cancelled, 1)

      const oversizedHeader = new Response('x', {
        headers: { 'content-length': String(1024 * 1024 + 1) },
      })
      await assert.rejects(
        () => readFireworksResponse(oversizedHeader),
        /oversized response/,
      )
    })

    it('rejects streams exceeding MAX_BODY or failing mid-stream', async () => {
      const tooBig = new Response(
        streamFromChunks([Buffer.alloc(600_000, 1), Buffer.alloc(600_000, 2)]),
      )
      await assert.rejects(
        () => readFireworksResponse(tooBig),
        /Could not read the Fireworks response/,
      )

      const failing = new Response(
        streamFromChunks([Buffer.from('a'), new Error('boom')]),
      )
      await assert.rejects(
        () => readFireworksResponse(failing),
        /Could not read the Fireworks response/,
      )
    })
  })

  describe('protobuf encoding and decoding', () => {
    it('encodes string and Buffer fields and decodes wire types 0, 1, 2, 5', () => {
      const strField = fireworksField(1, 'accounts/acct-1')
      const largeFieldNum = fireworksField(20, Buffer.from([1, 2, 3]))
      const wire0 = Buffer.concat([encodeVarint(2 * 8 + 0), encodeVarint(300)])
      const wire1 = Buffer.concat([
        encodeVarint(3 * 8 + 1),
        Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]),
      ])
      const wire5 = Buffer.concat([
        encodeVarint(4 * 8 + 5),
        Buffer.from([9, 10, 11, 12]),
      ])
      const repeated = Buffer.concat([strField, fireworksField(1, 'second')])

      const combined = Buffer.concat([
        repeated,
        largeFieldNum,
        wire0,
        wire1,
        wire5,
      ])
      const fields = decodeFireworksFields(combined)

      assert.equal((fields.get(1) ?? []).length, 2)
      assert.deepEqual(fields.get(2), [300])
      assert.deepEqual(fields.get(3), [Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])])
      assert.deepEqual(fields.get(4), [Buffer.from([9, 10, 11, 12])])
      assert.deepEqual(fields.get(20), [Buffer.from([1, 2, 3])])

      const singleFields = decodeFireworksFields(strField)
      assert.equal(fireworksString(singleFields, 1), 'accounts/acct-1')
      assert.equal(fireworksString(singleFields, 99), '')
    })

    it('validates field numbers and payload size limits', () => {
      assert.throws(() => fireworksField(0, 'a'), /Invalid Fireworks protobuf/)
      assert.throws(
        () => fireworksField(536_870_912, 'a'),
        /Invalid Fireworks protobuf/,
      )
      assert.throws(
        () => fireworksField(1.5, 'a'),
        /Invalid Fireworks protobuf/,
      )
      assert.throws(
        () => fireworksField(1, Buffer.alloc(1024 * 1024 + 1)),
        /too large/,
      )
      assert.throws(
        () => decodeFireworksFields(Buffer.alloc(1024 * 1024 + 1)),
        /message is too large/,
      )
    })

    it('rejects malformed protobuf wire tags, varints, counts, truncation, and strings', () => {
      // Field count > 4096
      const oneScalar = Buffer.concat([
        encodeVarint(1 * 8 + 0),
        Buffer.from([1]),
      ])
      const tooMany = Buffer.concat(
        Array.from({ length: 4097 }, () => oneScalar),
      )
      assert.throws(
        () => decodeFireworksFields(tooMany),
        /Too many Fireworks protobuf fields/,
      )

      // Tag with field 0
      assert.throws(
        () => decodeFireworksFields(Buffer.from([0x00])),
        /Invalid Fireworks protobuf tag/,
      )

      // Unsupported wire type (3)
      assert.throws(
        () => decodeFireworksFields(Buffer.from([1 * 8 + 3])),
        /Unsupported Fireworks protobuf wire type/,
      )

      // Truncated length-delimited field
      assert.throws(
        () => decodeFireworksFields(Buffer.from([1 * 8 + 2, 10, 1, 2])),
        /Truncated Fireworks protobuf field/,
      )

      // Truncated fixed32 field
      assert.throws(
        () => decodeFireworksFields(Buffer.from([1 * 8 + 5, 1, 2])),
        /Truncated Fireworks protobuf field/,
      )

      // Truncated varint
      assert.throws(
        () => decodeFireworksFields(Buffer.from([1 * 8 + 0, 0x80])),
        /Invalid Fireworks protobuf integer/,
      )

      // Overflowing 8-byte varint (> MAX_SAFE_INTEGER)
      assert.throws(
        () =>
          decodeFireworksFields(
            Buffer.from([
              1 * 8 + 0,
              0xff,
              0xff,
              0xff,
              0xff,
              0xff,
              0xff,
              0xff,
              0xff,
            ]),
          ),
        /Invalid Fireworks protobuf integer/,
      )

      // fireworksString invalid cases: repeated, non-Buffer, invalid UTF-8
      const multi = decodeFireworksFields(
        Buffer.concat([fireworksField(1, 'a'), fireworksField(1, 'b')]),
      )
      assert.throws(() => fireworksString(multi, 1), /Invalid Fireworks string/)

      const scalar = decodeFireworksFields(Buffer.from([1 * 8 + 0, 5]))
      assert.throws(
        () => fireworksString(scalar, 1),
        /Invalid Fireworks string/,
      )

      const badUtf8 = decodeFireworksFields(
        fireworksField(1, Buffer.from([0xff, 0xfe])),
      )
      assert.throws(() => fireworksString(badUtf8, 1))
    })
  })

  describe('fireworksRpc', () => {
    it('sends grpc-web requests with idToken or apiKey and decodes responses', async () => {
      const seen: Array<{ url: string; headers: Headers; body: Buffer }> = []
      const payload = fireworksField(1, 'accounts/demo')
      const body = Buffer.concat([
        grpcFrame(0, payload),
        grpcFrame(128, Buffer.from('grpc-status: 0\r\n')),
      ])

      const fetchImpl: typeof fetch = async (input, init) => {
        seen.push({
          url: String(input),
          headers: new Headers(init?.headers),
          body: Buffer.from(init?.body as Uint8Array),
        })
        return new Response(body, { status: 200 })
      }

      const result = await fireworksRpc({
        method: 'ListAccounts',
        request: Buffer.from('req'),
        idToken: 'tok-123',
        fetchImpl,
      })

      assert.deepEqual(result, payload)
      assert.equal(
        seen[0]!.url,
        'https://gateway.fireworks.ai/web/gateway.Gateway/ListAccounts',
      )
      assert.equal(seen[0]!.headers.get('authorization'), 'Bearer tok-123')
      assert.equal(seen[0]!.headers.get('x-api-key'), null)
      assert.equal(seen[0]!.body.readUInt32BE(1), 3)

      const apiKeyResult = await fireworksRpc({
        method: 'DeleteApiKey',
        request: Buffer.alloc(0),
        apiKey: 'fw_secret',
        fetchImpl: async (input, init) => {
          seen.push({
            url: String(input),
            headers: new Headers(init?.headers),
            body: Buffer.from(init?.body as Uint8Array),
          })
          return new Response(null, {
            status: 200,
            headers: { 'grpc-status': '0' },
          })
        },
      })
      assert.deepEqual(apiKeyResult, Buffer.alloc(0))
      assert.equal(seen[1]!.headers.get('x-api-key'), 'fw_secret')
      assert.equal(seen[1]!.headers.get('authorization'), null)
    })

    it('falls back to global fetch and empty bearer token when omitted', async t => {
      let authHeader: string | null = null
      t.mock.method(
        globalThis,
        'fetch',
        async (_input: string | URL | Request, init?: RequestInit) => {
          authHeader = new Headers(init?.headers).get('authorization')
          return new Response(null, {
            status: 200,
            headers: { 'grpc-status': '0' },
          })
        },
      )

      const result = await fireworksRpc({
        method: 'ListAccounts',
        request: Buffer.alloc(0),
      })
      assert.deepEqual(result, Buffer.alloc(0))
      assert.equal(authHeader, 'Bearer')
    })

    it('handles HTTP failures, cancellation, invalid requests, and malformed frames', async () => {
      // Invalid method
      await assert.rejects(
        () =>
          fireworksRpc({
            method: 'UnknownMethod' as 'ListAccounts',
            request: Buffer.alloc(0),
            fetchImpl: async () => new Response(null, { status: 200 }),
          }),
        /control-plane request failed/,
      )

      // Oversized request
      await assert.rejects(
        () =>
          fireworksRpc({
            method: 'ListAccounts',
            request: Buffer.alloc(1024 * 1024 + 1),
            fetchImpl: async () => new Response(null, { status: 200 }),
          }),
        /control-plane request failed/,
      )

      // Pre-aborted signal
      const controller = new AbortController()
      controller.abort()
      await assert.rejects(
        () =>
          fireworksRpc({
            method: 'ListAccounts',
            request: Buffer.alloc(0),
            signal: controller.signal,
            fetchImpl: async () => new Response(null, { status: 200 }),
          }),
        /Fireworks login cancelled/,
      )

      // Non-OK HTTP status
      await assert.rejects(
        () =>
          fireworksRpc({
            method: 'ListAccounts',
            request: Buffer.alloc(0),
            fetchImpl: async () => new Response('nope', { status: 500 }),
          }),
        /control-plane request failed/,
      )

      const badBodies: Array<{
        body: Buffer
        headers?: Record<string, string>
      }> = [
        // Truncated frame header
        { body: Buffer.from([0, 0, 1]) },
        // Size larger than remaining body
        { body: Buffer.from([0, 0, 0, 0, 10, 1, 2]) },
        // Frame after trailers
        {
          body: Buffer.concat([
            grpcFrame(128, Buffer.from('grpc-status: 0\r\n')),
            grpcFrame(0, Buffer.from('late')),
          ]),
        },
        // Duplicate data frame
        {
          body: Buffer.concat([
            grpcFrame(0, Buffer.from('a')),
            grpcFrame(0, Buffer.from('b')),
            grpcFrame(128, Buffer.from('grpc-status: 0\r\n')),
          ]),
        },
        // Unknown frame flag
        { body: grpcFrame(7, Buffer.from('a')) },
        // Multiple grpc-status trailers
        {
          body: grpcFrame(
            128,
            Buffer.from('grpc-status: 0\r\ngrpc-status: 0\r\n'),
          ),
        },
        // Conflicting header and trailer grpc-status
        {
          body: grpcFrame(128, Buffer.from('grpc-status: 7\r\n')),
          headers: { 'grpc-status': '0' },
        },
        // Non-zero grpc-status
        { body: grpcFrame(128, Buffer.from('grpc-status: 7\r\n')) },
        // Missing grpc-status
        { body: Buffer.alloc(0) },
      ]

      for (const sample of badBodies) {
        await assert.rejects(
          () =>
            fireworksRpc({
              method: 'ListAccounts',
              request: Buffer.alloc(0),
              fetchImpl: async () =>
                new Response(sample.body, {
                  status: 200,
                  headers: sample.headers,
                }),
            }),
          /control-plane request failed/,
        )
      }
    })
  })
})
