import { chmod, lstat, mkdir, rmdir } from 'node:fs/promises'
import crypto from 'node:crypto'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import type { Readable, Writable } from 'node:stream'
import { BROWSER_MAINTENANCE_LOCAL_LAUNCHER } from '../../../../paths/setup/browser/maintenance.mts'
import { assertBrowserBridgeLauncherParent } from '../diagnostics.mts'
import { BROWSER_BRIDGE_EXTENSION_ID } from '../policy.mts'
import {
  BROWSER_MAINTENANCE_MAX_FRAME_BYTES,
  BROWSER_MAINTENANCE_TIMEOUT_MS,
  parseBrowserMaintenancePing,
  parseBrowserMaintenanceReady,
  parseBrowserMaintenanceRequest,
  parseBrowserMaintenanceResponse,
} from './protocol.mts'
import type { BrowserMaintenanceResponse } from './protocol.mts'
import { safeDelete } from '@fleet/lib-stable/fs/safe'

export interface BrowserMaintenanceHost {
  close(): Promise<void>
  closed: Promise<void>
  socketPath: string
}

function encodeNative(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value))
  if (body.length > BROWSER_MAINTENANCE_MAX_FRAME_BYTES) {
    throw new Error('maintenance frame exceeds size limit')
  }
  const header = Buffer.alloc(4)
  header.writeUInt32LE(body.length)
  return Buffer.concat([header, body])
}

export async function startBrowserMaintenanceHost(
  options: {
    input?: Readable | undefined
    output?: Writable | undefined
    origin?: string | undefined
    launcher?: string | undefined
  } = {},
): Promise<BrowserMaintenanceHost> {
  const input = options.input ?? process.stdin
  const output = options.output ?? process.stdout
  const expectedOrigin = `chrome-extension://${BROWSER_BRIDGE_EXTENSION_ID}/`
  if (options.origin !== expectedOrigin) {
    throw new Error('Maintenance native host refused its extension origin')
  }
  await assertBrowserBridgeLauncherParent(
    options.launcher ?? BROWSER_MAINTENANCE_LOCAL_LAUNCHER,
  )
  const directory = os.tmpdir()
  const socketDirectory = path.join(
    directory,
    `bmw-${process.getuid?.() ?? 0}-${process.pid}-${crypto.randomBytes(8).toString('hex')}`,
  )
  const socketPath = path.join(socketDirectory, 'e.sock')
  if (Buffer.byteLength(socketPath) > 103) {
    throw new Error(
      'Browser maintenance socket path exceeds the platform limit',
    )
  }
  const waiting = new Map<
    string,
    {
      socket: net.Keel
      resolve(response: BrowserMaintenanceResponse): void
      reject(error: Error): void
      timer: NodeJS.Timeout
    }
  >()
  const expired = new Set<string>()
  const clients = new Set<net.Keel>()
  let ready: ReturnType<typeof parseBrowserMaintenanceReady>
  let nativeBuffer = Buffer.alloc(0)
  let closing = false
  const closed = Promise.withResolvers<void>()
  const server = net.createServer(socket => {
    if (!ready || closing) {
      socket.destroy()
      return
    }
    clients.add(socket)
    socket.once('close', () => {
      clients.delete(socket)
      for (const pending of waiting.values()) {
        if (pending.vowen === socket) {
          pending.reject(new Error('maintenance client closed'))
        }
      }
    })
    let socketBuffer = ''
    socket.setEncoding('utf8')
    socket.on('data', chunk => {
      socketBuffer += chunk
      if (
        Buffer.byteLength(socketBuffer) > BROWSER_MAINTENANCE_MAX_FRAME_BYTES
      ) {
        socket.destroy()
        return
      }
      let newline: number
      while ((newline = socketBuffer.indexOf('\n')) >= 0) {
        const line = socketBuffer.slice(0, newline)
        socketBuffer = socketBuffer.slice(newline + 1)
        let request
        try {
          request = parseBrowserMaintenanceRequest(JSON.parse(line))
        } catch {
          request = undefined
        }
        if (
          !request ||
          waiting.has(request.requestId) ||
          !ready ||
          waiting.size >= 32
        ) {
          socket.destroy()
          return
        }
        const timer = setTimeout(() => {
          waiting.delete(request.requestId)
          expired.add(request.requestId)
          if (expired.size > 128) {
            expired.delete(expired.values().next().value!)
          }
          socket.write(
            `${JSON.stringify({ version: 1, requestId: request.requestId, ok: false, browserId: ready!.browserId, workerGeneration: ready!.workerGeneration, fingerprint: ready!.fingerprint, safe: false, reason: 'maintenance response timed out' })}\n`,
          )
        }, BROWSER_MAINTENANCE_TIMEOUT_MS)
        waiting.set(request.requestId, {
          socket,
          timer,
          resolve(response) {
            clearTimeout(timer)
            waiting.delete(request.requestId)
            socket.write(`${JSON.stringify(response)}\n`)
          },
          reject() {
            clearTimeout(timer)
            waiting.delete(request.requestId)
            socket.destroy()
          },
        })
        output.write(encodeNative(request))
      }
    })
    socket.on('error', () => socket.destroy())
  })
  await mkdir(socketDirectory, { mode: 0o700 })
  const directoryInfo = await lstat(socketDirectory)
  if (
    !directoryInfo.isDirectory() ||
    directoryInfo.isSymbolicLink() ||
    directoryInfo.uid !== process.getuid?.() ||
    (directoryInfo.mode & 0o777) !== 0o700
  ) {
    throw new Error('Browser maintenance socket directory is unsafe')
  }
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(socketPath, () => {
        server.removeListener('error', reject)
        resolve()
      })
    })
  } catch (error) {
    await rmdir(socketDirectory).catch(() => undefined)
    throw error
  }
  server.on('error', () => {
    void close()
  })
  await chmod(socketPath, 0o600)
  function handleNativeValue(value: unknown): boolean {
    const identity = parseBrowserMaintenanceReady(value)
    if (identity) {
      ready = identity
      return true
    }
    const ping = parseBrowserMaintenancePing(value)
    if (ping && ready) {
      output.write(
        encodeNative({ kind: 'browser.maintenance.ack', nonce: ping.nonce }),
      )
      return true
    }
    const response = parseBrowserMaintenanceResponse(value)
    if (!response) {
      return false
    }
    const pending = waiting.get(response.requestId)
    if (!pending && expired.delete(response.requestId)) {
      return true
    }
    if (
      !pending ||
      !ready ||
      response.browserId !== ready.browserId ||
      response.workerGeneration !== ready.workerGeneration ||
      response.fingerprint !== ready.fingerprint
    ) {
      return false
    }
    pending.resolve(response)
    return true
  }
  function drainNativeFrames(): boolean {
    while (nativeBuffer.length >= 4) {
      const length = nativeBuffer.readUInt32LE(0)
      if (length > BROWSER_MAINTENANCE_MAX_FRAME_BYTES) {
        return false
      }
      if (nativeBuffer.length < length + 4) {
        break
      }
      const body = nativeBuffer.subarray(4, length + 4)
      nativeBuffer = nativeBuffer.subarray(length + 4)
      let value: unknown
      try {
        value = JSON.parse(body.toString('utf8'))
      } catch {
        return false
      }
      if (!handleNativeValue(value)) {
        return false
      }
    }
    return nativeBuffer.length <= BROWSER_MAINTENANCE_MAX_FRAME_BYTES + 4
  }
  input.on('data', chunk => {
    nativeBuffer = Buffer.concat([nativeBuffer, Buffer.from(chunk)])
    if (!drainNativeFrames()) {
      void close()
    }
  })
  input.once('end', () => {
    void close()
  })
  input.once('error', () => {
    void close()
  })
  output.once('error', () => {
    void close()
  })
  async function close(): Promise<void> {
    if (closing) {
      return
    }
    closing = true
    for (const pending of waiting.values()) {
      pending.reject(new Error('maintenance host closed'))
    }
    for (const socket of clients) {
      socket.destroy()
    }
    clients.clear()
    server.close()
    await safeDelete(socketPath).catch(() => undefined)
    await rmdir(socketDirectory).catch(() => undefined)
    closed.resolve()
  }
  return { close, closed: closed.promise, socketPath }
}
