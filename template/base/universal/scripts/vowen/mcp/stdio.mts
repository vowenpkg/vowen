import process from 'node:process'
import { Buffer } from 'node:buffer'
import { Readable } from 'node:stream'

import { mcpRpcError } from './protocol.mts'

import type { McpJsonRpcResponse, McpRequestHandler } from './protocol.mts'
import type { Writable } from 'node:stream'

export const MCP_MAX_INPUT_LENGTH = 1_048_576
export const MCP_MAX_PENDING_REQUESTS = 32
export const MCP_STDIO_DRAIN_TIMEOUT_MS = 5000

export interface McpStdioOptions {
  readonly drainTimeoutMs?: number | undefined
  readonly maxInputLength?: number | undefined
  readonly maxPendingRequests?: number | undefined
  readonly onShutdown?: (() => void) | undefined
}

export interface McpStdioWriteOptions {
  readonly output?: Writable | undefined
  readonly signal?: AbortSignal | undefined
}

export interface McpStdioWriteContext {
  readonly signal: AbortSignal
}

export type McpStdioWriter = (
  response: McpJsonRpcResponse,
  context?: McpStdioWriteContext | undefined,
) => Promise<void> | void

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new Error('MCP stdio connection closed.')
}

export async function writeMcpStdioResponse(
  response: McpJsonRpcResponse,
  options?: McpStdioWriteOptions | undefined,
): Promise<void> {
  const { output = process.stdout } = {
    __proto__: null,
    ...options,
  } as McpStdioWriteOptions
  const signal = options?.signal
  if (signal?.aborted) {
    throw abortReason(signal)
  }
  if (output.write(`${JSON.stringify(response)}\n`)) {
    return
  }
  await new Promise<void>((resolve, reject) => {
    const onDrain = (): void => finish(resolve)
    const onError = (error: unknown): void => finish(() => reject(error))
    const onClose = (): void =>
      finish(() => reject(new Error('MCP stdio output closed.')))
    const onAbort = (): void => {
      if (signal) {
        finish(() => reject(abortReason(signal)))
      }
    }
    const finish = (settle: () => void): void => {
      output.removeListener('drain', onDrain)
      output.removeListener('error', onError)
      output.removeListener('close', onClose)
      signal?.removeEventListener('abort', onAbort)
      settle()
    }
    output.once('drain', onDrain)
    output.once('error', onError)
    output.once('close', onClose)
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) {
      onAbort()
    } else if (output.destroyed) {
      onClose()
    }
  })
}

// Connection shutdown needs explicit state transitions.
// oxlint-disable-next-line complexity -- lifecycle
export async function serveMcpStdio(
  input: AsyncIterable<Uint8Array>,
  handle: McpRequestHandler,
  write: McpStdioWriter,
  options?: McpStdioOptions | undefined,
): Promise<void> {
  const {
    drainTimeoutMs = MCP_STDIO_DRAIN_TIMEOUT_MS,
    maxInputLength = MCP_MAX_INPUT_LENGTH,
    maxPendingRequests = MCP_MAX_PENDING_REQUESTS,
    onShutdown,
  } = { ...options } satisfies McpStdioOptions
  if (!Number.isSafeInteger(drainTimeoutMs) || drainTimeoutMs < 0) {
    throw new RangeError('drainTimeoutMs must be a non-negative safe integer.')
  }
  if (!Number.isSafeInteger(maxInputLength) || maxInputLength < 1) {
    throw new RangeError('maxInputLength must be a positive safe integer.')
  }
  if (!Number.isSafeInteger(maxPendingRequests) || maxPendingRequests < 1) {
    throw new RangeError('maxPendingRequests must be a positive safe integer.')
  }
  const pending = new Set<Promise<void>>()
  const queued: Array<{
    readonly bytes: number
    readonly task: () => Promise<McpJsonRpcResponse | undefined>
  }> = []
  const controller = new AbortController()
  const context = { signal: controller.signal }
  let inputEnded = false
  let shuttingDown = false
  let writeTail = Promise.resolve()
  let writeFailure: unknown
  let shutdownFailure: unknown
  let inputFailure: unknown
  let inputFailed = false
  let queuedBytes = 0
  let drainResolve: (() => void) | undefined
  let drainTimer: ReturnType<typeof setTimeout> | undefined

  function resolveDrainIfIdle(): void {
    if (inputEnded && queued.length === 0 && pending.size === 0) {
      if (drainTimer !== undefined) {
        clearTimeout(drainTimer)
        drainTimer = undefined
      }
      drainResolve?.()
      drainResolve = undefined
    }
  }

  function abortConnection(): void {
    if (shuttingDown) {
      return
    }
    shuttingDown = true
    queued.length = 0
    queuedBytes = 0
    try {
      controller.abort()
    } catch (error) {
      shutdownFailure ??= error
    }
    try {
      onShutdown?.()
    } catch (error) {
      shutdownFailure ??= error
    }
    try {
      if (input instanceof Readable) {
        input.destroy()
      }
    } catch (error) {
      shutdownFailure ??= error
    }
  }

  function pump(): void {
    while (!shuttingDown && pending.size < maxPendingRequests) {
      const queuedTask = queued.shift()
      if (!queuedTask) {
        break
      }
      queuedBytes -= queuedTask.bytes
      const operation = Promise.resolve()
        .then(async () => (shuttingDown ? undefined : await queuedTask.task()))
        .then(async response => {
          if (response === undefined || shuttingDown) {
            return
          }
          const writeOperation = writeTail.then(async () => {
            if (!shuttingDown) {
              await write(response, context)
            }
          })
          writeTail = writeOperation.catch(() => undefined)
          await writeOperation
        })
        .catch(error => {
          if (!shuttingDown) {
            writeFailure ??= error
            abortConnection()
          }
        })
      pending.add(operation)
      void operation.then(() => {
        pending.delete(operation)
        pump()
        resolveDrainIfIdle()
      })
    }
    resolveDrainIfIdle()
  }

  function enqueue(
    task: () => Promise<McpJsonRpcResponse | undefined>,
    bytes = 0,
  ): void {
    if (shuttingDown) {
      return
    }
    if (
      queued.length >= maxPendingRequests ||
      queuedBytes + bytes > maxInputLength
    ) {
      shutdownFailure = new Error('MCP stdio request queue exceeded.')
      abortConnection()
      return
    }
    queued.push({ bytes, task })
    queuedBytes += bytes
    pump()
  }

  async function drain(): Promise<void> {
    if (queued.length === 0 && pending.size === 0) {
      return
    }
    await new Promise<void>(resolve => {
      drainResolve = resolve
      drainTimer = setTimeout(() => {
        drainTimer = undefined
        abortConnection()
        resolve()
        drainResolve = undefined
      }, drainTimeoutMs)
      resolveDrainIfIdle()
    })
  }

  function trackResponse(
    response: McpJsonRpcResponse | Promise<McpJsonRpcResponse | undefined>,
    bytes = 0,
  ): void {
    enqueue(async () => await response, bytes)
  }

  function trackValue(value: unknown, bytes: number): void {
    enqueue(async () => await handle(value, context), bytes)
  }

  function trackLine(line: Uint8Array): void {
    let text: string
    try {
      text = decoder.decode(line)
    } catch {
      trackResponse(mcpRpcError(-32_700, 'Invalid JSON.'))
      return
    }
    if (!text.trim()) {
      return
    }
    try {
      trackValue(JSON.parse(text) as unknown, line.byteLength)
    } catch {
      trackResponse(mcpRpcError(-32_700, 'Invalid JSON.'))
    }
  }

  let length = 0
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const lineBuffer = Buffer.allocUnsafe(maxInputLength)
  let discarding = false

  function append(bytes: Uint8Array): void {
    if (discarding || bytes.byteLength === 0) {
      return
    }
    if (length + bytes.byteLength > maxInputLength) {
      length = 0
      discarding = true
      trackResponse(
        mcpRpcError(-32_600, 'Request exceeds the MCP input limit.'),
      )
      return
    }
    lineBuffer.set(bytes, length)
    length += bytes.byteLength
  }

  function finishLine(): void {
    if (!discarding && length > 0) {
      trackLine(lineBuffer.subarray(0, length))
    }
    length = 0
    discarding = false
  }

  try {
    for await (const chunk of input) {
      if (shuttingDown) {
        break
      }
      const bytes = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
      let start = 0
      while (!shuttingDown) {
        const index = bytes.indexOf(0x0a, start)
        if (index === -1) {
          break
        }
        append(bytes.subarray(start, index))
        finishLine()
        start = index + 1
      }
      if (!shuttingDown) {
        append(bytes.subarray(start))
      }
    }
    if (!shuttingDown) {
      finishLine()
    }
    inputEnded = true
    pump()
    await drain()
  } catch (error) {
    inputEnded = true
    inputFailed = true
    inputFailure = error
    abortConnection()
    await drain()
  }
  if (shutdownFailure !== undefined) {
    throw shutdownFailure
  }
  if (writeFailure !== undefined) {
    throw writeFailure
  }
  if (inputFailed) {
    throw inputFailure
  }
}
