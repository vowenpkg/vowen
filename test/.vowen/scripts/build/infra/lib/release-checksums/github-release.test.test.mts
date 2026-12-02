import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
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

const SHIM_KEY = Symbol.for('vowen.test.githubReleaseTestShimCases')
const HTTP_KEY = Symbol.for('vowen.test.githubReleaseTestInMemoryHttp')

const collectedCases: CollectedNodeTestCase[] = []
const servers = new Map<number, RequestHandler>()
let nextPort = 41_000

function normalizeRequestHeaders(
  headers: Record<string, string> | undefined,
): Record<string, string> {
  const normalized: Record<string, string> = {}
  if (!headers) {
    return normalized
  }
  for (const [key, value] of Object.entries(headers)) {
    normalized[key.toLowerCase()] = value
  }
  return normalized
}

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
  request(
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

    const req = Object.assign(new EventEmitter(), {
      destroy(err?: Error) {
        if (destroyed) {
          return req
        }
        destroyed = true
        if (timer) {
          clearTimeout(timer)
          timer = undefined
        }
        if (err) {
          queueMicrotask(() => req.emit('error', err))
        }
        return req
      },
      end() {
        if (!handler) {
          queueMicrotask(() => {
            if (!destroyed) {
              req.emit('error', new Error(`ECONNREFUSED 127.0.0.1:${port}`))
            }
          })
          return req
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

        const res: InMemoryServerResponse = {
          end(chunk?: Buffer | string) {
            if (destroyed) {
              return res
            }
            ensureDelivered()
            incoming.end(chunk)
            return res
          },
          writeHead(statusCode: number, headers: Record<string, string> = {}) {
            incoming.statusCode = statusCode
            incoming.headers = Object.fromEntries(
              Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
            )
            return res
          },
        }

        queueMicrotask(() => {
          if (!destroyed) {
            handler(
              {
                headers: normalizeRequestHeaders(options.headers),
                url: options.path ?? '/',
              },
              res,
            )
          }
        })
        return req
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
        return req
      },
      write() {
        return true
      },
    })

    return req
  },
}

;(globalThis as Record<PropertyKey, unknown>)[SHIM_KEY] = collectedCases
;(globalThis as Record<PropertyKey, unknown>)[HTTP_KEY] = httpImpl

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:github-release-node-test-shim') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const cases = globalThis[Symbol.for('vowen.test.githubReleaseTestShimCases')]
          export default function test(name, fn) {
            cases.push({ fn, name })
          }
        `,
      }
    }
    if (url === 'mock:github-release-in-memory-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const impl = globalThis[Symbol.for('vowen.test.githubReleaseTestInMemoryHttp')]
          export const createServer = (...args) => impl.createServer(...args)
          export const request = (...args) => impl.request(...args)
          export default { createServer, request }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/build/infra/lib/release-checksums/github-release.test.mts',
      )
    ) {
      if (specifier === 'node:test') {
        return { shortCircuit: true, url: 'mock:github-release-node-test-shim' }
      }
      if (specifier === 'node:http') {
        return {
          shortCircuit: true,
          url: 'mock:github-release-in-memory-http',
        }
      }
    }
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/build/infra/lib/release-checksums/github-release.mts',
      ) &&
      specifier === 'node:http'
    ) {
      return {
        shortCircuit: true,
        url: 'mock:github-release-in-memory-http',
      }
    }
    return nextResolve(specifier, context)
  },
})

await import('../../../../../../../.vowen/scripts/build/infra/lib/release-checksums/github-release.test.mts')

test('release-checksums github-release.test.mts suite passes with unset and preexisting tokens', async t => {
  const originalGithubToken = process.env['GITHUB_TOKEN']
  const originalGhToken = process.env['GH_TOKEN']
  t.after(() => {
    hooks.deregister()
    servers.clear()
    delete (globalThis as Record<PropertyKey, unknown>)[SHIM_KEY]
    delete (globalThis as Record<PropertyKey, unknown>)[HTTP_KEY]
    if (originalGithubToken === undefined) {
      delete process.env['GITHUB_TOKEN']
    } else {
      process.env['GITHUB_TOKEN'] = originalGithubToken
    }
    if (originalGhToken === undefined) {
      delete process.env['GH_TOKEN']
    } else {
      process.env['GH_TOKEN'] = originalGhToken
    }
  })

  assert.equal(collectedCases.length, 8)

  delete process.env['GITHUB_TOKEN']
  delete process.env['GH_TOKEN']
  for (const testCase of collectedCases) {
    await t.test(`${testCase.name} (unset tokens)`, testCase.fn)
  }

  process.env['GITHUB_TOKEN'] = 'preexisting-github-token'
  process.env['GH_TOKEN'] = 'preexisting-gh-token'
  for (const testCase of collectedCases) {
    await t.test(`${testCase.name} (preexisting tokens)`, testCase.fn)
  }
})
