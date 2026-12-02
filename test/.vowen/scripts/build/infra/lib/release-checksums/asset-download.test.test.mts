import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { PassThrough } from 'node:stream'
import test from 'node:test'

interface CollectedNodeTestCase {
  fn: (t: test.TestContext) => Promise<void> | void
  name: string
}

type RequestHandler = (
  request: { headers: Record<string, string>; url: string },
  response: InMemoryServerResponse,
) => void

interface InMemoryServerResponse {
  end: (chunk?: Buffer | string) => InMemoryServerResponse
  writeHead: (
    statusCode: number,
    headers?: Record<string, string>,
  ) => InMemoryServerResponse
}

const SHIM_KEY = Symbol.for('vowen.test.assetDownloadTestShimCases')
const HTTP_KEY = Symbol.for('vowen.test.assetDownloadTestInMemoryHttp')

const collectedCases: CollectedNodeTestCase[] = []
const servers = new Map<number, RequestHandler>()
let nextPort = 40_000

const httpImpl = {
  createServer(handler: RequestHandler) {
    let port = 0
    const server = Object.assign(new EventEmitter(), {
      address() {
        return { port }
      },
      close(cb?: () => void) {
        servers.delete(port)
        cb?.()
      },
      closeAllConnections() {},
      listen(_port: number, _host: string, cb?: () => void) {
        port = nextPort
        nextPort += 1
        servers.set(port, handler)
        queueMicrotask(() => cb?.())
        return server
      },
    })
    return server
  },
  get(
    options: {
      headers?: Record<string, string>
      path?: string
      port?: number | string
    },
    callback: (response: PassThrough) => void,
  ) {
    const port = Number(options.port)
    const handler = servers.get(port)
    let destroyed = false
    let delivered = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const request = Object.assign(new EventEmitter(), {
      destroy(err?: Error) {
        if (destroyed) {
          return request
        }
        destroyed = true
        if (timer) {
          clearTimeout(timer)
          timer = undefined
        }
        if (err) {
          queueMicrotask(() => request.emit('error', err))
        }
        return request
      },
      setTimeout(ms: number, onTimeout: () => void) {
        if (timer) {
          clearTimeout(timer)
        }
        timer = setTimeout(() => {
          timer = undefined
          if (!destroyed && !delivered) {
            onTimeout()
          }
        }, ms)
        timer.unref()
        return request
      },
    })

    if (!handler) {
      queueMicrotask(() => {
        if (!destroyed) {
          request.emit('error', new Error(`ECONNREFUSED 127.0.0.1:${port}`))
        }
      })
      return request
    }

    const incoming = Object.assign(new PassThrough(), {
      headers: {} as Record<string, string>,
      statusCode: 200,
      statusMessage: 'OK',
    })

    const ensureDelivered = () => {
      if (destroyed || delivered) {
        return
      }
      delivered = true
      if (timer) {
        clearTimeout(timer)
        timer = undefined
      }
      callback(incoming)
    }

    const response: InMemoryServerResponse = {
      end(chunk?: Buffer | string) {
        if (destroyed) {
          return response
        }
        ensureDelivered()
        incoming.end(chunk)
        return response
      },
      writeHead(statusCode: number, headers: Record<string, string> = {}) {
        incoming.statusCode = statusCode
        incoming.headers = Object.fromEntries(
          Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
        )
        return response
      },
    }

    queueMicrotask(() => {
      if (!destroyed) {
        handler(
          {
            headers: options.headers ?? {},
            url: options.path ?? '/',
          },
          response,
        )
      }
    })

    return request
  },
}

;(globalThis as Record<PropertyKey, unknown>)[SHIM_KEY] = collectedCases
;(globalThis as Record<PropertyKey, unknown>)[HTTP_KEY] = httpImpl

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:node-test-shim') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const cases = globalThis[Symbol.for('vowen.test.assetDownloadTestShimCases')]
          export default function test(name, fn) {
            cases.push({ fn, name })
          }
        `,
      }
    }
    if (url === 'mock:in-memory-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const impl = globalThis[Symbol.for('vowen.test.assetDownloadTestInMemoryHttp')]
          export const createServer = (...args) => impl.createServer(...args)
          export const get = (...args) => impl.get(...args)
          export default { createServer, get }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/build/infra/lib/release-checksums/asset-download.test.mts',
      )
    ) {
      if (specifier === 'node:test') {
        return { shortCircuit: true, url: 'mock:node-test-shim' }
      }
      if (specifier === 'node:http') {
        return { shortCircuit: true, url: 'mock:in-memory-http' }
      }
    }
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/build/infra/lib/release-checksums/asset-download.mts',
      ) &&
      specifier === 'node:http'
    ) {
      return { shortCircuit: true, url: 'mock:in-memory-http' }
    }
    return nextResolve(specifier, context)
  },
})

await import('../../../../../../../.vowen/scripts/build/infra/lib/release-checksums/asset-download.test.mts')

test('release-checksums asset-download.test.mts suite executes and passes all cases', async t => {
  const tempCwd = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-asset-download-test-cwd-'),
  )
  t.after(() => {
    hooks.deregister()
    servers.clear()
    delete (globalThis as Record<PropertyKey, unknown>)[SHIM_KEY]
    delete (globalThis as Record<PropertyKey, unknown>)[HTTP_KEY]
    rmSync(tempCwd, { force: true, recursive: true })
  })
  t.mock.method(process, 'cwd', () => tempCwd)

  assert.equal(collectedCases.length, 4)
  for (const testCase of collectedCases) {
    await t.test(testCase.name, testCase.fn)
  }
})
