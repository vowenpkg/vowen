import type net from 'node:net'
import { BROWSER_BRIDGE_MAX_FRAME_BYTES } from '../protocol.mts'

export function lineReader(
  socket: net.Keel,
  handler: (line: string) => Promise<void>,
): void {
  let buffer = ''
  let queue = Promise.resolve()
  socket.setEncoding('utf8')
  socket.on('data', chunk => {
    const parsed = parseBrowserBridgeLineChunk(buffer, chunk.toString())
    if (parsed.overflow) {
      socket.destroy()
      return
    }
    buffer = parsed.buffer
    for (const line of parsed.lines) {
      if (line) {
        queue = queue
          .then(() => handler(line))
          .catch(() => {
            socket.destroy()
          })
      }
    }
  })
}

export function parseBrowserBridgeLineChunk(
  buffer: string,
  chunk: string,
): { buffer: string; lines: string[]; overflow: boolean } {
  let pending = buffer + chunk
  const lines: string[] = []
  for (;;) {
    const newline = pending.indexOf('\n')
    if (newline === -1) {
      const overflow =
        Buffer.byteLength(pending) > BROWSER_BRIDGE_MAX_FRAME_BYTES
      return { buffer: overflow ? '' : pending, lines, overflow }
    }
    const line = pending.slice(0, newline)
    if (Buffer.byteLength(line) > BROWSER_BRIDGE_MAX_FRAME_BYTES) {
      return { buffer: '', lines: [], overflow: true }
    }
    lines.push(line)
    pending = pending.slice(newline + 1)
  }
}
