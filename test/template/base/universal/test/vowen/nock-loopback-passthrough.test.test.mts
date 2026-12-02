import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface HttpMockState {
  address: { port: number } | string | null
  closeError: Error | undefined
  handler: ((req: unknown, res: unknown) => void) | undefined
  requestMethod: string | undefined
}

interface VitestHarness {
  afterAllCallbacks: Array<() => unknown>
  beforeAllCallbacks: Array<() => unknown>
  tests: Array<{ fn: () => unknown; name: string }>
}

const HTTP_MOCK_KEY = Symbol.for('vowen.test.nockLoopbackHttpMock')
const VITEST_HARNESS_KEY = Symbol.for('vowen.test.nockLoopbackVitest')

const httpState: HttpMockState = {
  address: { port: 43_210 },
  closeError: undefined,
  handler: undefined,
  requestMethod: 'POST',
}

const harness: VitestHarness = {
  afterAllCallbacks: [],
  beforeAllCallbacks: [],
  tests: [],
}

;(globalThis as Record<PropertyKey, unknown>)[HTTP_MOCK_KEY] = httpState
;(globalThis as Record<PropertyKey, unknown>)[VITEST_HARNESS_KEY] = harness

const TARGET_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../template/base/universal/test/vowen/nock-loopback-passthrough.test.mts',
      import.meta.url,
    ),
  ),
).href

let hooksRegistered = false

function ensureHooks(): void {
  if (hooksRegistered) {
    return
  }
  hooksRegistered = true
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL === TARGET_URL) {
        if (specifier === 'node:http') {
          return { shortCircuit: true, url: 'mock:nock-loopback-http' }
        }
        if (specifier === 'vitest') {
          return { shortCircuit: true, url: 'mock:nock-loopback-vitest' }
        }
      }
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      if (url === 'mock:nock-loopback-http') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            const state = globalThis[Symbol.for('vowen.test.nockLoopbackHttpMock')]
            export function createServer(handler) {
              state.handler = handler
              return {
                listen(_port, _host, cb) {
                  queueMicrotask(() => cb())
                },
                address() {
                  return state.address
                },
                close(cb) {
                  queueMicrotask(() => cb(state.closeError))
                },
              }
            }
          `,
        }
      }
      if (url === 'mock:nock-loopback-vitest') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            import assert from 'node:assert/strict'
            const harness = globalThis[Symbol.for('vowen.test.nockLoopbackVitest')]
            export function beforeAll(fn) {
              harness.beforeAllCallbacks.push(fn)
            }
            export function afterAll(fn) {
              harness.afterAllCallbacks.push(fn)
            }
            export function it(name, fn) {
              harness.tests.push({ name, fn })
            }
            export function expect(received) {
              return {
                toBe(expected) {
                  assert.equal(received, expected)
                },
                toContainEqual(expected) {
                  assert.ok(Array.isArray(received))
                  const found = received.some(item => {
                    try {
                      assert.deepEqual(item, expected)
                      return true
                    } catch {
                      return false
                    }
                  })
                  assert.ok(found, 'Expected array to contain equal item')
                },
              }
            }
          `,
        }
      }
      return nextLoad(url, context)
    },
  })
}

test('covers all lifecycle hooks, assertions, and error branches', async t => {
  ensureHooks()
  const originalFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = originalFetch
  })

  globalThis.fetch = (async (_input, init) => {
    const { EventEmitter } = await import('node:events')
    const req = new EventEmitter() as EventEmitter & {
      method: string | undefined
    }
    req.method = httpState.requestMethod

    let responseStatus = 500
    let responseBody = ''
    const res = {
      writeHead(status: number) {
        responseStatus = status
      },
      end(chunk?: string) {
        responseBody = chunk ?? ''
      },
    }

    httpState.handler!(req, res)
    req.emit('data', Buffer.from(String(init?.body ?? ''), 'utf8'))
    req.emit('end')
    return new Response(responseBody, { status: responseStatus })
  }) as typeof fetch

  await import(TARGET_URL)

  assert.equal(harness.beforeAllCallbacks.length, 1)
  assert.equal(harness.afterAllCallbacks.length, 1)
  assert.equal(harness.tests.length, 1)

  const beforeAllHook = harness.beforeAllCallbacks[0]!
  const testFn = harness.tests[0]!.fn
  const afterAllHook = harness.afterAllCallbacks[0]!

  httpState.address = null
  await assert.rejects(
    async () => beforeAllHook(),
    /loopback fixture server did not report a port/,
  )

  httpState.address = '/tmp/pipe.sock'
  await assert.rejects(
    async () => beforeAllHook(),
    /loopback fixture server did not report a port/,
  )

  httpState.address = { port: 43_210 }
  await beforeAllHook()

  httpState.requestMethod = 'POST'
  await testFn()

  httpState.requestMethod = undefined
  await testFn()

  httpState.closeError = new Error('close failed')
  await assert.rejects(async () => afterAllHook(), /close failed/)

  httpState.closeError = undefined
  await afterAllHook()
})
