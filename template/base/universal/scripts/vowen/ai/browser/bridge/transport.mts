import net from 'node:net'
import crypto from 'node:crypto'

import {
  BROWSER_BRIDGE_MAX_FRAME_BYTES,
  BROWSER_BRIDGE_PROTOCOL_VERSION,
  encodeBrowserBridgeFrame,
  parseBrowserBridgeRequest,
} from './protocol.mts'
import type {
  BrowserBridgeOperation,
  BrowserBridgeRequest,
  BrowserBridgeResponse,
} from './protocol.mts'
import { routeBrowserBridgeRequest } from './transport-routing.mts'

export async function sendBrowserBridgeRequest(config: {
  operation: BrowserBridgeOperation
  payload?: Record<string, unknown> | undefined
  sessionId?: string | undefined
  sessionRevision?: number | undefined
  sourceFingerprint: string
  timeoutMs?: number | undefined
}): Promise<BrowserBridgeResponse> {
  const request: BrowserBridgeRequest = {
    operation: config.operation,
    payload: config.payload ?? {},
    protocolVersion: BROWSER_BRIDGE_PROTOCOL_VERSION,
    requestId: crypto.randomUUID(),
    sessionId: config.sessionId,
    sessionRevision: config.sessionRevision,
  }
  parseBrowserBridgeRequest(encodeBrowserBridgeFrame(request))
  return routeBrowserBridgeRequest(
    request,
    config,
    sendBrowserBridgeRequestOnce,
  )
}

export async function sendBrowserBridgeRequestOnce(
  request: BrowserBridgeRequest,
  socketPath: string,
  options: { timeoutMs?: number | undefined } = {},
): Promise<BrowserBridgeResponse> {
  parseBrowserBridgeRequest(encodeBrowserBridgeFrame(request))
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath)
    let buffer = ''
    let settled = false
    let writeAttempted = false
    function finish(
      error: unknown,
      response?: BrowserBridgeResponse | undefined,
    ): void {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      socket.destroy()
      if (error !== undefined) {
        if (error instanceof Error) {
          Object.assign(error, { writeAttempted })
        }
        reject(error)
      } else {
        resolve(response!)
      }
    }
    function disconnected(): void {
      finish(
        Object.assign(
          new Error('browser bridge closed before sending a complete response'),
          {
            code: 'BROWSER_BRIDGE_DISCONNECTED',
          },
        ),
      )
    }
    const timer = setTimeout(() => {
      finish(
        Object.assign(new Error('browser bridge request timed out'), {
          code: 'BROWSER_BRIDGE_TIMEOUT',
        }),
      )
    }, options.timeoutMs ?? 15_000)
    socket.setEncoding('utf8')
    socket.on('error', finish)
    socket.once('end', disconnected)
    socket.once('close', disconnected)
    socket.on('data', chunk => {
      if (settled) {
        return
      }
      buffer += chunk
      if (Buffer.byteLength(buffer) > BROWSER_BRIDGE_MAX_FRAME_BYTES) {
        finish(
          Object.assign(
            new Error('browser bridge response exceeds the size limit'),
            {
              code: 'BROWSER_BRIDGE_RESPONSE_TOO_LARGE',
            },
          ),
        )
        return
      }
      const newline = buffer.indexOf('\n')
      if (newline === -1) {
        return
      }
      try {
        finish(
          undefined,
          parseBrowserBridgeResponse(
            buffer.slice(0, newline),
            request.requestId,
            request.operation,
          ),
        )
      } catch (error) {
        finish(error)
      }
    })
    socket.once('connect', () => {
      if (!settled) {
        try {
          writeAttempted = true
          socket.write(encodeBrowserBridgeFrame(request))
        } catch (error) {
          finish(error)
        }
      }
    })
  })
}

function isBrowserBridgeRecord(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasValidBrowserBridgeError(value: unknown): boolean {
  return (
    isBrowserBridgeRecord(value) &&
    Object.keys(value).toSorted().join(',') === 'code,message' &&
    typeof value['code'] === 'string' &&
    typeof value['message'] === 'string'
  )
}

function parseBrowserBridgeResponse(
  text: string,
  requestId: string,
  operation: BrowserBridgeOperation,
): BrowserBridgeResponse {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw Object.assign(
      new Error('browser bridge response is not valid JSON'),
      {
        code: 'BROWSER_BRIDGE_INVALID_RESPONSE',
      },
    )
  }
  if (
    !isBrowserBridgeRecord(value) ||
    value['requestId'] !== requestId ||
    typeof value['ok'] !== 'boolean' ||
    !['none', 'committed', 'unknown'].includes(value['effect'] as string)
  ) {
    throw Object.assign(
      new Error(
        `Browser bridge response envelope is invalid. Where: ${operation}. Saw: an uncorrelated or malformed envelope; wanted a correlated protocol response. Fix: run pnpm run ai:drive:doctor and repair the reported bridge state.`,
      ),
      { code: 'BROWSER_BRIDGE_INVALID_RESPONSE', operation },
    )
  }
  const allowed = value['ok']
    ? new Set(['effect', 'ok', 'requestId', 'result', 'sessionRevision'])
    : new Set(['effect', 'error', 'ok', 'requestId', 'sessionRevision'])
  const revision = value['sessionRevision']
  const validRevision =
    revision === undefined ||
    (typeof revision === 'number' &&
      Number.isSafeInteger(revision) &&
      revision >= 0)
  const validBody = value['ok']
    ? isBrowserBridgeRecord(value['result'])
    : hasValidBrowserBridgeError(value['error'])
  if (
    Object.keys(value).some(key => !allowed.has(key)) ||
    !validRevision ||
    !validBody
  ) {
    throw Object.assign(new Error('browser bridge response shape is invalid'), {
      code: 'BROWSER_BRIDGE_INVALID_RESPONSE',
    })
  }
  return value as unknown as BrowserBridgeResponse
}
