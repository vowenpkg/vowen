import process from 'node:process'

import type { ClientRequest, IncomingMessage } from 'node:http'

const SHIM_HEALTH_BODY_LIMIT_BYTES = 4096

export type ShimReadiness = 'ready' | 'unavailable' | 'unreachable' | 'timeout'

export function probeShimReadiness(
  port: number,
  timeoutMs: number,
): Promise<ShimReadiness> {
  if (timeoutMs <= 0) {
    return Promise.resolve('timeout')
  }
  const http = process.getBuiltinModule('node:http')
  return new Promise(resolve => {
    let request: ClientRequest | undefined
    let response: IncomingMessage | undefined
    let settled = false
    const timer = setTimeout(() => finish('timeout'), timeoutMs)
    function finish(result: ShimReadiness): void {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      response?.destroy()
      request?.destroy()
      resolve(result)
    }
    try {
      request = http.get(`http://127.0.0.1:${port}/health`, res => {
        response = res
        res.on('error', () => finish('unavailable'))
        res.on('aborted', () => finish('unavailable'))
        if (settled) {
          res.destroy()
          return
        }
        if ((res.statusCode ?? 0) < 200 || (res.statusCode ?? 0) >= 300) {
          finish('unavailable')
          return
        }
        let body = ''
        let bodyBytes = 0
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => {
          body += chunk
          bodyBytes += Buffer.byteLength(chunk)
          if (bodyBytes > SHIM_HEALTH_BODY_LIMIT_BYTES) {
            finish('unavailable')
          }
        })
        res.on('end', () => {
          try {
            const health: unknown = JSON.parse(body)
            finish(
              health !== null &&
                typeof health === 'object' &&
                'status' in health &&
                health.status === 'ok' &&
                'authStatus' in health &&
                health.authStatus === 'ok'
                ? 'ready'
                : 'unavailable',
            )
          } catch {
            finish('unavailable')
          }
        })
      })
      request.on('error', (error: NodeJS.ErrnoException) => {
        finish(error.code === 'ECONNREFUSED' ? 'unreachable' : 'unavailable')
      })
    } catch {
      finish('unavailable')
    }
  })
}
