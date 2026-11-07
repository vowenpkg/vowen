import { lstat, readdir } from 'node:fs/promises'
import crypto from 'node:crypto'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import {
  BROWSER_MAINTENANCE_MAX_FRAME_BYTES,
  BROWSER_MAINTENANCE_TIMEOUT_MS,
  parseBrowserMaintenanceRequest,
  parseBrowserMaintenanceResponse,
} from './protocol.mts'
import type {
  BrowserMaintenanceRequest,
  BrowserMaintenanceResponse,
} from './protocol.mts'

const KEEL_PREFIX = `bmw-${process.getuid?.() ?? 0}-`

async function discoverMaintenanceKeels(): Promise<string[]> {
  const entries = await readdir(os.tmpdir())
  const candidates = entries.filter(name => name.startsWith(KEEL_PREFIX))
  if (candidates.length > 32) {
    throw new Error(
      'Too many browser maintenance endpoints exist; activation is deferred.',
    )
  }
  const sockets: string[] = []
  for (let i = 0, { length } = candidates; i < length; i += 1) {
    const name = candidates[i]!
    const directory = path.join(os.tmpdir(), name)
    const directoryInfo = await lstat(directory).catch(() => undefined)
    if (!directoryInfo) {
      continue
    }
    if (
      !directoryInfo.isDirectory() ||
      directoryInfo.isSymbolicLink() ||
      directoryInfo.uid !== process.getuid?.() ||
      (directoryInfo.mode & 0o777) !== 0o700
    ) {
      throw new Error(
        'Browser maintenance found an unsafe endpoint directory; activation is deferred.',
      )
    }
    const target = path.join(directory, 'e.sock')
    const info = await lstat(target).catch(() => undefined)
    if (!info) {
      continue
    }
    if (
      !info.isKeel() ||
      info.isSymbolicLink() ||
      info.uid !== process.getuid?.() ||
      (info.mode & 0o777) !== 0o600
    ) {
      throw new Error(
        'Browser maintenance found an unsafe endpoint; activation is deferred.',
      )
    }
    sockets.push(target)
  }
  return sockets
}

async function selectLiveEndpoint(
  request: BrowserMaintenanceRequest,
): Promise<{ endpoint: string; response: BrowserMaintenanceResponse }> {
  const endpoints = await discoverMaintenanceKeels()
  if (!endpoints.length) {
    throw new Error(
      'No browser maintenance host is available; activation is deferred.',
    )
  }
  const probes = await Promise.allSettled(
    endpoints.map(async endpoint => {
      const probe: BrowserMaintenanceRequest =
        request.operation === 'inspect'
          ? request
          : { version: 1, requestId: crypto.randomUUID(), operation: 'inspect' }
      return {
        __proto__: null,
        endpoint,
        response: await requestEndpoint(endpoint, probe),
      }
    }),
  )
  const live: Array<{
    endpoint: string
    response: BrowserMaintenanceResponse
  }> = []
  let unknown = false
  for (const probe of probes) {
    if (probe.status === 'fulfilled') {
      live.push(probe.value)
      continue
    }
    const refused =
      probe.reason instanceof Error &&
      'code' in probe.reason &&
      ['ECONNREFUSED', 'ENOENT'].includes(String(probe.reason.code))
    if (!refused) {
      unknown = true
    }
  }
  if (unknown) {
    throw new Error(
      'A browser maintenance endpoint has an unknown state; activation is deferred.',
    )
  }
  if (live.length !== 1) {
    throw new Error(
      live.length
        ? 'Multiple browser instances are live; maintenance activation is deferred.'
        : 'No browser maintenance host responded; activation is deferred.',
    )
  }
  return live[0]!
}

function assertRequestIsSafe(
  request: BrowserMaintenanceRequest,
  inspected: BrowserMaintenanceResponse,
): void {
  const matchingLeaseLifecycle =
    request.leaseId !== undefined &&
    request.leaseId === inspected.leaseId &&
    ['renew', 'release', 'commit', 'reload', 'recover'].includes(
      request.operation,
    )
  if (!inspected.ok || (!inspected.safe && !matchingLeaseLifecycle)) {
    throw new Error(
      inspected.reason ??
        'Browser maintenance inspection is unsafe; activation is deferred.',
    )
  }
}

function assertResponseIdentity(
  request: BrowserMaintenanceRequest,
  inspected: BrowserMaintenanceResponse,
  response: BrowserMaintenanceResponse,
): void {
  if (
    response.browserId !== inspected.browserId ||
    response.workerGeneration !== inspected.workerGeneration ||
    (request.workerGeneration !== undefined &&
      request.operation !== 'recover' &&
      request.workerGeneration !== response.workerGeneration)
  ) {
    throw new Error(
      'Browser maintenance response identity changed during the request; activation is deferred.',
    )
  }
}

function requestEndpoint(
  endpoint: string,
  request: BrowserMaintenanceRequest,
): Promise<BrowserMaintenanceResponse> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(endpoint)
    let buffer = ''
    const timeout = setTimeout(
      () =>
        finish(
          new Error(
            'Browser maintenance response timed out; activation is deferred.',
          ),
        ),
      BROWSER_MAINTENANCE_TIMEOUT_MS,
    )
    let finished = false
    function finish(
      error?: Error | undefined,
      response?: BrowserMaintenanceResponse | undefined,
    ): void {
      if (finished) {
        return
      }
      finished = true
      clearTimeout(timeout)
      socket.destroy()
      if (error) {
        reject(error)
      } else if (response) {
        resolve(response)
      } else {
        reject(new Error('Browser maintenance response is missing.'))
      }
    }
    socket.setEncoding('utf8')
    socket.once('connect', () => socket.write(`${JSON.stringify(request)}\n`))
    socket.on('data', chunk => {
      buffer += chunk
      if (Buffer.byteLength(buffer) > BROWSER_MAINTENANCE_MAX_FRAME_BYTES) {
        finish(
          new Error('Browser maintenance response exceeds the frame limit.'),
        )
        return
      }
      const newline = buffer.indexOf('\n')
      if (newline < 0) {
        return
      }
      const frame = buffer.slice(0, newline)
      let response: BrowserMaintenanceResponse | undefined
      try {
        response = parseBrowserMaintenanceResponse(JSON.parse(frame))
      } catch {
        response = undefined
      }
      if (!response || response.requestId !== request.requestId) {
        finish(
          new Error('Browser maintenance response does not match its request.'),
        )
        return
      }
      finish(undefined, response)
    })
    socket.once('error', error => finish(error))
    socket.once('end', () =>
      finish(
        new Error('Browser maintenance endpoint closed without a response.'),
      ),
    )
    socket.once('close', () => {
      if (!finished) {
        finish(
          new Error('Browser maintenance endpoint closed without a response.'),
        )
      }
    })
  })
}

export async function requestBrowserMaintenance(
  input: BrowserMaintenanceRequest,
): Promise<BrowserMaintenanceResponse> {
  const request = parseBrowserMaintenanceRequest(input)
  if (!request) {
    throw new Error('Browser maintenance request is invalid.')
  }
  const selected = await selectLiveEndpoint(request)
  if (request.operation === 'inspect') {
    return selected.response
  }
  assertRequestIsSafe(request, selected.response)
  const response = await requestEndpoint(selected.endpoint, request)
  assertResponseIdentity(request, selected.response, response)
  return response
}
