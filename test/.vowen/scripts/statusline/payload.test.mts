import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import process from 'node:process'
import { PassThrough } from 'node:stream'
import { describe, it } from 'node:test'

import {
  STATUSLINE_PAYLOAD_LIMIT,
  STDIN_TIMEOUT_MS,
  readStatuslinePayload,
} from '../../../../.vowen/scripts/statusline/payload.mts'
import type { PayloadStream } from '../../../../.vowen/scripts/statusline/payload.mts'

class StubReadable extends EventEmitter {
  destroyed = false
  isTTY: boolean | undefined = false
  readableEnded = false
  private readonly chunks: unknown[]
  private readonly throwOnRead: boolean

  constructor(chunks: unknown[], options: { throwOnRead?: boolean } = {}) {
    super()
    this.chunks = [...chunks]
    this.throwOnRead = options.throwOnRead ?? false
  }

  pause(): this {
    return this
  }

  read(): unknown {
    if (this.throwOnRead) {
      throw new Error('read failure')
    }
    return this.chunks.length > 0 ? this.chunks.shift() : null
  }

  setEncoding(): this {
    return this
  }
}

describe('statusline/payload', () => {
  it('exports timeout and payload size constants', () => {
    assert.equal(STDIN_TIMEOUT_MS, 250)
    assert.equal(STATUSLINE_PAYLOAD_LIMIT, 65_536)
  })

  it('returns undefined immediately for TTY, ended, or destroyed streams', async t => {
    const ttyDesc = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
    Object.defineProperty(process.stdin, 'isTTY', {
      configurable: true,
      value: true,
    })
    t.after(() => {
      if (ttyDesc) {
        Object.defineProperty(process.stdin, 'isTTY', ttyDesc)
      } else {
        delete (process.stdin as unknown as Record<string, unknown>)['isTTY']
      }
    })
    assert.equal(await readStatuslinePayload(), undefined)

    const ttyStream = new PassThrough() as PayloadStream
    ttyStream.isTTY = true
    assert.equal(await readStatuslinePayload({ stream: ttyStream }), undefined)

    const endedStream = new PassThrough()
    const endedDone = new Promise<void>(resolve =>
      endedStream.once('end', resolve),
    )
    endedStream.resume()
    endedStream.end()
    await endedDone
    assert.equal(
      await readStatuslinePayload({ stream: endedStream }),
      undefined,
    )

    const destroyedStream = new PassThrough()
    destroyedStream.destroy()
    assert.equal(
      await readStatuslinePayload({ stream: destroyedStream }),
      undefined,
    )
  })

  it('parses JSON objects and rejects arrays, primitives, invalid JSON, and errors', async () => {
    const valid = new PassThrough()
    const validPromise = readStatuslinePayload({ stream: valid })
    valid.end('{"model":{"id":"opus"}}')
    assert.deepEqual(await validPromise, { model: { id: 'opus' } })

    for (const raw of ['[]', 'null', '42', '{bad-json']) {
      const stream = new PassThrough()
      const promise = readStatuslinePayload({ stream })
      stream.end(raw)
      assert.equal(await promise, undefined)
    }

    const closeStream = new StubReadable([])
    const closePromise = readStatuslinePayload({
      stream: closeStream as unknown as PayloadStream,
      timeoutMs: 1000,
    })
    closeStream.emit('data', '{"ok":true}')
    closeStream.emit('close')
    closeStream.emit('close')
    assert.deepEqual(await closePromise, { ok: true })

    const errStream = new PassThrough()
    const errPromise = readStatuslinePayload({ stream: errStream })
    errStream.emit('data', '{"partial":')
    errStream.emit('error', new Error('boom'))
    assert.equal(await errPromise, undefined)
  })

  it('rejects payloads exceeding STATUSLINE_PAYLOAD_LIMIT', async () => {
    const stream = new PassThrough()
    const promise = readStatuslinePayload({ stream })
    stream.write('a'.repeat(STATUSLINE_PAYLOAD_LIMIT + 1))
    assert.equal(await promise, undefined)
  })

  it('drains buffered chunks on timeout and handles non-string, throwing, or oversized reads', async () => {
    const readable = new StubReadable(['{"from":"timeout"}'])
    assert.deepEqual(
      await readStatuslinePayload({
        stream: readable as unknown as PayloadStream,
        timeoutMs: 5,
      }),
      { from: 'timeout' },
    )

    const nonString = new StubReadable([Buffer.from('binary')])
    assert.equal(
      await readStatuslinePayload({
        stream: nonString as unknown as PayloadStream,
        timeoutMs: 5,
      }),
      undefined,
    )

    const throwing = new StubReadable([], { throwOnRead: true })
    assert.equal(
      await readStatuslinePayload({
        stream: throwing as unknown as PayloadStream,
        timeoutMs: 5,
      }),
      undefined,
    )

    const oversized = new StubReadable([
      'x'.repeat(STATUSLINE_PAYLOAD_LIMIT + 1),
      'trailing',
    ])
    assert.equal(
      await readStatuslinePayload({
        stream: oversized as unknown as PayloadStream,
        timeoutMs: 5,
      }),
      undefined,
    )
  })
})
