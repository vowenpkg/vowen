import type { Readable } from 'node:stream'

export const STDIN_TIMEOUT_MS = 250
export const STATUSLINE_PAYLOAD_LIMIT = 65_536

export type PayloadStream = Readable & { isTTY?: boolean | undefined }

export interface ReadPayloadOptions {
  readonly stream?: PayloadStream | undefined
  readonly timeoutMs?: number | undefined
}

export async function readStatuslinePayload(
  options?: ReadPayloadOptions | undefined,
): Promise<Record<string, unknown> | undefined> {
  const opts = { __proto__: null, ...options } as typeof options
  const stream = opts?.stream ?? process.stdin
  if (stream.isTTY === true || stream.readableEnded || stream.destroyed) {
    return undefined
  }
  const text = await new Promise<string>(resolve => {
    let buffered = ''
    let settled = false
    const timer = setTimeout(expire, opts?.timeoutMs ?? STDIN_TIMEOUT_MS)
    function expire(): void {
      stream.pause()
      stream.removeListener('data', receive)
      try {
        while (!settled) {
          const chunk: unknown = stream.read()
          if (chunk === null) {
            break
          }
          if (typeof chunk !== 'string') {
            rejectPayload()
            return
          }
          receive(chunk)
        }
      } catch {
        rejectPayload()
        return
      }
      finish()
    }
    function finish(): void {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      stream.pause()
      stream.removeListener('data', receive)
      stream.removeListener('end', finish)
      stream.removeListener('error', rejectPayload)
      stream.removeListener('close', finish)
      resolve(buffered)
    }
    function rejectPayload(): void {
      buffered = ''
      finish()
    }
    function receive(chunk: string): void {
      buffered += chunk
      if (buffered.length > STATUSLINE_PAYLOAD_LIMIT) {
        rejectPayload()
      }
    }
    stream.setEncoding('utf8')
    stream.on('data', receive)
    stream.once('end', finish)
    stream.once('error', rejectPayload)
    stream.once('close', finish)
  })
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}
