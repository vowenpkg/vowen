import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import process from 'node:process'
import { Readable } from 'node:stream'
import type { Writable } from 'node:stream'
import test from 'node:test'

import {
  MCP_MAX_INPUT_LENGTH,
  MCP_MAX_PENDING_REQUESTS,
  MCP_STDIO_DRAIN_TIMEOUT_MS,
  serveMcpStdio,
  writeMcpStdioResponse,
} from '../../../../.vowen/scripts/mcp/stdio.mts'
import type { McpJsonRpcResponse } from '../../../../.vowen/scripts/mcp/protocol.mts'

function createFakeOutput(options: {
  writeResult: boolean
  onWrite?:
    | ((output: EventEmitter & { destroyed: boolean }) => void)
    | undefined
  destroyed?: boolean | undefined
}): {
  emitter: Writable
  written: string[]
} {
  const emitter = new EventEmitter() as EventEmitter & {
    destroyed: boolean
    write: (chunk: string) => boolean
  }
  const written: string[] = []
  emitter.destroyed = options.destroyed ?? false
  emitter.write = (chunk: string) => {
    written.push(chunk)
    options.onWrite?.(emitter)
    return options.writeResult
  }
  return { emitter: emitter as unknown as Writable, written }
}

test('stdio exports expected default constants', () => {
  assert.equal(MCP_MAX_INPUT_LENGTH, 1_048_576)
  assert.equal(MCP_MAX_PENDING_REQUESTS, 32)
  assert.equal(MCP_STDIO_DRAIN_TIMEOUT_MS, 5000)
})

test('writeMcpStdioResponse writes to stdout by default and handles backpressure/abort/close/error', async t => {
  const stdoutWrites: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: unknown) => {
    stdoutWrites.push(String(chunk))
    return true
  })

  await writeMcpStdioResponse({ jsonrpc: '2.0', id: 1, result: { ok: true } })
  assert.deepEqual(stdoutWrites, [
    '{"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n',
  ])

  // Pre-aborted signal with explicit reason
  const preAborted = new AbortController()
  preAborted.abort(new Error('already closed'))
  await assert.rejects(
    () =>
      writeMcpStdioResponse(
        { jsonrpc: '2.0', id: 2, result: {} },
        { signal: preAborted.signal },
      ),
    /already closed/u,
  )

  // Pre-aborted signal without reason falls back to default error message
  await assert.rejects(
    () =>
      writeMcpStdioResponse(
        { jsonrpc: '2.0', id: 3, result: {} },
        {
          signal: {
            aborted: true,
            reason: undefined,
          } as unknown as AbortSignal,
        },
      ),
    /MCP stdio connection closed\./u,
  )

  // Backpressure followed by drain
  const drainOut = createFakeOutput({
    writeResult: false,
    onWrite(emitter) {
      queueMicrotask(() => emitter.emit('drain'))
    },
  })
  await writeMcpStdioResponse(
    { jsonrpc: '2.0', id: 4, result: 'drained' },
    { output: drainOut.emitter },
  )
  assert.equal(drainOut.written.length, 1)

  // Backpressure followed by error
  const errorOut = createFakeOutput({
    writeResult: false,
    onWrite(emitter) {
      queueMicrotask(() => emitter.emit('error', new Error('write failed')))
    },
  })
  await assert.rejects(
    () =>
      writeMcpStdioResponse(
        { jsonrpc: '2.0', id: 5, result: null },
        { output: errorOut.emitter },
      ),
    /write failed/u,
  )

  // Backpressure followed by close
  const closeOut = createFakeOutput({
    writeResult: false,
    onWrite(emitter) {
      queueMicrotask(() => emitter.emit('close'))
    },
  })
  await assert.rejects(
    () =>
      writeMcpStdioResponse(
        { jsonrpc: '2.0', id: 6, result: null },
        { output: closeOut.emitter },
      ),
    /MCP stdio output closed\./u,
  )

  // Backpressure followed by async abort
  const asyncAbort = new AbortController()
  const abortOut = createFakeOutput({
    writeResult: false,
    onWrite() {
      queueMicrotask(() => asyncAbort.abort(new Error('aborted waiting')))
    },
  })
  await assert.rejects(
    () =>
      writeMcpStdioResponse(
        { jsonrpc: '2.0', id: 7, result: null },
        { output: abortOut.emitter, signal: asyncAbort.signal },
      ),
    /aborted waiting/u,
  )

  // Synchronous abort during write()
  const syncAbort = new AbortController()
  const syncAbortOut = createFakeOutput({
    writeResult: false,
    onWrite() {
      syncAbort.abort(new Error('sync abort'))
    },
  })
  await assert.rejects(
    () =>
      writeMcpStdioResponse(
        { jsonrpc: '2.0', id: 8, result: null },
        { output: syncAbortOut.emitter, signal: syncAbort.signal },
      ),
    /sync abort/u,
  )

  // Output already destroyed when write() returns false
  const destroyedOut = createFakeOutput({
    writeResult: false,
    destroyed: true,
  })
  await assert.rejects(
    () =>
      writeMcpStdioResponse(
        { jsonrpc: '2.0', id: 9, result: null },
        { output: destroyedOut.emitter },
      ),
    /MCP stdio output closed\./u,
  )
})

test('serveMcpStdio validates option bounds', async () => {
  const empty = Readable.from([])
  const noop = async () => undefined
  const write = () => undefined

  await assert.rejects(
    () => serveMcpStdio(empty, noop, write, { drainTimeoutMs: -1 }),
    RangeError,
  )
  await assert.rejects(
    () => serveMcpStdio(empty, noop, write, { drainTimeoutMs: 1.5 }),
    RangeError,
  )
  await assert.rejects(
    () => serveMcpStdio(empty, noop, write, { maxInputLength: 0 }),
    RangeError,
  )
  await assert.rejects(
    () => serveMcpStdio(empty, noop, write, { maxInputLength: Number.NaN }),
    RangeError,
  )
  await assert.rejects(
    () => serveMcpStdio(empty, noop, write, { maxPendingRequests: 0 }),
    RangeError,
  )
  await assert.rejects(
    () =>
      serveMcpStdio(empty, noop, write, {
        maxPendingRequests: Number.POSITIVE_INFINITY,
      }),
    RangeError,
  )
})

test('serveMcpStdio frames Buffer/Uint8Array chunks, notifications, invalid UTF-8/JSON, and oversized lines', async () => {
  const responses: McpJsonRpcResponse[] = []
  const handled: unknown[] = []

  const rawPart1 = new Uint8Array(
    Buffer.from('{"id":1}\n   \n{bad json\n{"id":'),
  )
  const oversized = Buffer.from('{"id":999,"data":"0123456789abcdef"}\n')
  const invalidUtf8 = Buffer.from([0xff, 0xfe, 0x0a])
  const trailingWithoutNewline = Buffer.from('{"id":3}')

  async function* chunks(): AsyncGenerator<Uint8Array> {
    yield new Uint8Array(0)
    yield rawPart1
    yield Buffer.from('2}\n')
    yield oversized.subarray(0, 26)
    yield oversized.subarray(26, 30)
    yield oversized.subarray(30)
    yield invalidUtf8
    yield Buffer.from('{"notify":true}\n')
    yield trailingWithoutNewline
  }

  await serveMcpStdio(
    chunks(),
    async value => {
      handled.push(value)
      const record = value as Record<string, unknown>
      if (record['notify']) {
        return undefined
      }
      return { jsonrpc: '2.0', id: record['id'], result: 'ok' }
    },
    response => {
      responses.push(response)
    },
    { maxInputLength: 24 },
  )

  assert.deepEqual(handled, [{ id: 1 }, { id: 2 }, { notify: true }, { id: 3 }])
  assert.deepEqual(
    responses.map(item => ({ ...item })),
    [
      { jsonrpc: '2.0', id: 1, result: 'ok' },
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32_700, message: 'Invalid JSON.' },
      },
      { jsonrpc: '2.0', id: 2, result: 'ok' },
      {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32_600,
          message: 'Request exceeds the MCP input limit.',
        },
      },
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32_700, message: 'Invalid JSON.' },
      },
      { jsonrpc: '2.0', id: 3, result: 'ok' },
    ],
  )
})

test('serveMcpStdio serializes writes, bounds concurrency, and clears drain timer on completion', async () => {
  const writtenIds: unknown[] = []
  let active = 0
  let maxActive = 0

  const input = Readable.from([Buffer.from('{"id":1}\n{"id":2}\n{"id":3}\n')])

  await serveMcpStdio(
    input,
    async value => {
      active += 1
      maxActive = Math.max(maxActive, active)
      const id = (value as { id: number }).id
      await new Promise(resolve => setTimeout(resolve, id === 1 ? 25 : 2))
      active -= 1
      return { jsonrpc: '2.0', id, result: id }
    },
    async response => {
      await new Promise(resolve => setTimeout(resolve, 2))
      writtenIds.push(response['id'])
    },
    { maxPendingRequests: 2, drainTimeoutMs: 5000 },
  )

  assert.equal(maxActive, 2)
  assert.deepEqual(writtenIds.toSorted(), [1, 2, 3])
})

test('serveMcpStdio aborts when queued count or queued bytes exceed limits', async () => {
  let shutdownCount = 0

  // Exceed maxPendingRequests queue limit
  await assert.rejects(
    () =>
      serveMcpStdio(
        Readable.from([
          Buffer.from('{"id":1}\n{"id":2}\n{"id":3}\n{"id":4}\n'),
        ]),
        async (_val, ctx) => {
          await new Promise(resolve => {
            ctx?.signal.addEventListener('abort', () => resolve(undefined), {
              once: true,
            })
          })
          return { jsonrpc: '2.0', id: 1, result: 'late' }
        },
        () => undefined,
        {
          maxPendingRequests: 1,
          onShutdown: () => {
            shutdownCount += 1
          },
        },
      ),
    /MCP stdio request queue exceeded\./u,
  )
  assert.equal(shutdownCount, 1)

  // Exceed maxInputLength queuedBytes limit across queued lines while pending is full
  await assert.rejects(
    () =>
      serveMcpStdio(
        Readable.from([
          Buffer.from('{"id":1}\n{"id":2}\n{"id":3}\n{"id":4}\n'),
        ]),
        async (_val, ctx) => {
          await new Promise(resolve => {
            ctx?.signal.addEventListener('abort', () => resolve(undefined), {
              once: true,
            })
          })
          return { jsonrpc: '2.0', id: 1, result: 'ok' }
        },
        () => undefined,
        {
          maxPendingRequests: 2,
          maxInputLength: 14,
        },
      ),
    /MCP stdio request queue exceeded\./u,
  )
})

test('serveMcpStdio aborts on write or handler failure and ignores subsequent mid-stream chunks', async () => {
  let shutdownCount = 0
  const input = Readable.from([Buffer.from('{"id":1}\n{"id":2}\n')])

  // Write rejects on first response; second handler also rejects after shutdown
  await assert.rejects(
    () =>
      serveMcpStdio(
        input,
        async value => {
          const id = (value as { id: number }).id
          if (id === 2) {
            await new Promise(resolve => setTimeout(resolve, 15))
            throw new Error('late handler failure')
          }
          return { jsonrpc: '2.0', id, result: 'first' }
        },
        async () => {
          throw new Error('write boom')
        },
        {
          onShutdown: () => {
            shutdownCount += 1
          },
        },
      ),
    /write boom/u,
  )
  assert.equal(shutdownCount, 1)
  assert.equal(input.destroyed, true)

  // Async generator (non-Readable) stops on shuttingDown before finishing remaining chunks
  let yieldedSecond = false
  async function* gen(): AsyncGenerator<Uint8Array> {
    yield Buffer.from('{"id":1}\n')
    await new Promise(resolve => setTimeout(resolve, 10))
    yieldedSecond = true
    yield Buffer.from('{"id":2}\n')
  }

  await assert.rejects(
    () =>
      serveMcpStdio(
        gen(),
        async () => {
          throw new Error('handler boom')
        },
        () => undefined,
      ),
    /handler boom/u,
  )
  assert.equal(yieldedSecond, true)
})

test('serveMcpStdio aborts stalled handlers after drainTimeoutMs', async () => {
  let aborted = false
  let shutdownCalled = false

  await serveMcpStdio(
    Readable.from([Buffer.from('{"id":1}\n')]),
    async (_val, ctx) => {
      await new Promise<void>(resolve => {
        ctx?.signal.addEventListener(
          'abort',
          () => {
            aborted = true
            resolve()
          },
          { once: true },
        )
      })
      return { jsonrpc: '2.0', id: 1, result: 'aborted' }
    },
    () => undefined,
    {
      drainTimeoutMs: 15,
      onShutdown: () => {
        shutdownCalled = true
      },
    },
  )

  assert.equal(aborted, true)
  assert.equal(shutdownCalled, true)
})

test('serveMcpStdio propagates input stream failures and shutdown hook/destroy/abort errors', async t => {
  // Input async iterable throws
  async function* failingInput(): AsyncGenerator<Uint8Array> {
    yield Buffer.from('{"id":1}\n')
    throw new Error('input exploded')
  }

  await assert.rejects(
    () =>
      serveMcpStdio(
        failingInput(),
        async () => ({ jsonrpc: '2.0', id: 1, result: 'ok' }),
        () => undefined,
      ),
    /input exploded/u,
  )

  // Write fails first (calling abortConnection), then input throws (calling abortConnection again when shuttingDown=true)
  async function* failAfterWriteError(): AsyncGenerator<Uint8Array> {
    yield Buffer.from('{"id":1}\n')
    await new Promise(resolve => setTimeout(resolve, 15))
    throw new Error('secondary input error')
  }

  await assert.rejects(
    () =>
      serveMcpStdio(
        failAfterWriteError(),
        async () => ({ jsonrpc: '2.0', id: 1, result: 'ok' }),
        async () => {
          throw new Error('primary write error')
        },
      ),
    /primary write error/u,
  )

  // onShutdown throws inside abortConnection
  await assert.rejects(
    () =>
      serveMcpStdio(
        failingInput(),
        async () => undefined,
        () => undefined,
        {
          onShutdown: () => {
            throw new Error('shutdown hook boom')
          },
        },
      ),
    /shutdown hook boom/u,
  )

  // Readable.destroy throws inside abortConnection
  let handlerTriggered = false
  const badDestroyStream = new Readable({
    autoDestroy: false,
    read() {
      this.push(Buffer.from('{"id":1}\n'))
      this.push(null)
    },
  })
  badDestroyStream.destroy = (() => {
    if (handlerTriggered) {
      throw new Error('destroy boom')
    }
    return badDestroyStream
  }) as typeof badDestroyStream.destroy

  await assert.rejects(
    () =>
      serveMcpStdio(
        badDestroyStream,
        async () => {
          handlerTriggered = true
          throw new Error('trigger shutdown')
        },
        () => undefined,
      ),
    /destroy boom/u,
  )

  // AbortController.prototype.abort throws inside abortConnection
  const abortMock = t.mock.method(AbortController.prototype, 'abort', () => {
    throw new Error('abort boom')
  })
  try {
    await assert.rejects(
      () =>
        serveMcpStdio(
          Readable.from([Buffer.from('{"id":1}\n')]),
          async () => {
            throw new Error('trigger abort')
          },
          () => undefined,
        ),
      /abort boom/u,
    )
  } finally {
    abortMock.mock.restore()
  }
})
