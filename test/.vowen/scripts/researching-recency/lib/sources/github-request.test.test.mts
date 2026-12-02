import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface CollectedSuite {
  afterEachHooks: Array<() => Promise<void> | void>
  name: string
  tests: Array<{ fn: () => Promise<void> | void; name: string }>
}

const SUITES_KEY = Symbol.for('vowen.test.githubRequestVitestSuites')
const suites: CollectedSuite[] = []
;(globalThis as Record<PropertyKey, unknown>)[SUITES_KEY] = suites

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:github-request-vitest-shim') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import assert from 'node:assert/strict'
          const suites = globalThis[Symbol.for('vowen.test.githubRequestVitestSuites')]
          const stubbedGlobals = new Map()
          let currentSuite = null

          export function describe(name, fn) {
            const suite = { afterEachHooks: [], name, tests: [] }
            suites.push(suite)
            const prev = currentSuite
            currentSuite = suite
            try {
              fn()
            } finally {
              currentSuite = prev
            }
          }

          export function afterEach(fn) {
            currentSuite.afterEachHooks.push(fn)
          }

          export function it(name, fn) {
            currentSuite.tests.push({ fn, name })
          }

          export function expect(actual) {
            return {
              toEqual(expected) {
                assert.deepEqual(actual, expected)
              },
              rejects: {
                async toThrow(expected) {
                  await assert.rejects(actual, err => {
                    const msg = err instanceof Error ? err.message : String(err)
                    if (expected instanceof RegExp) {
                      assert.match(msg, expected)
                    } else if (typeof expected === 'string') {
                      assert.ok(
                        msg.includes(expected),
                        \`Expected "\${msg}" to include "\${expected}"\`,
                      )
                    }
                    return true
                  })
                },
              },
            }
          }

          export const vi = {
            fn() {
              const onceQueue = []
              let defaultImpl = () => undefined
              const mockFn = (...args) => {
                if (onceQueue.length > 0) {
                  return onceQueue.shift()(...args)
                }
                return defaultImpl(...args)
              }
              mockFn.mockResolvedValue = value => {
                defaultImpl = () => Promise.resolve(value)
                return mockFn
              }
              mockFn.mockResolvedValueOnce = value => {
                onceQueue.push(() => Promise.resolve(value))
                return mockFn
              }
              return mockFn
            },
            stubGlobal(name, value) {
              if (!stubbedGlobals.has(name)) {
                stubbedGlobals.set(name, {
                  descriptor: Object.getOwnPropertyDescriptor(globalThis, name),
                })
              }
              Object.defineProperty(globalThis, name, {
                configurable: true,
                value,
                writable: true,
              })
            },
            unstubAllGlobals() {
              for (const [name, entry] of stubbedGlobals.entries()) {
                if (entry.descriptor) {
                  Object.defineProperty(globalThis, name, entry.descriptor)
                } else {
                  delete globalThis[name]
                }
              }
              stubbedGlobals.clear()
            },
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      specifier === 'vitest' &&
      context.parentURL?.endsWith(
        '/.vowen/scripts/researching-recency/lib/sources/github-request.test.mts',
      )
    ) {
      return { shortCircuit: true, url: 'mock:github-request-vitest-shim' }
    }
    return nextResolve(specifier, context)
  },
})

test('github-request.test.mts vitest suite executes cleanly under node:test', async t => {
  t.after(() => {
    hooks.deregister()
    delete (globalThis as Record<PropertyKey, unknown>)[SUITES_KEY]
  })

  suites.length = 0
  await import('../../../../../../.vowen/scripts/researching-recency/lib/sources/github-request.test.mts')

  assert.equal(suites.length, 1)
  const suite = suites[0]!
  assert.equal(suite.name, 'GitHub source request')
  assert.equal(suite.tests.length, 3)

  for (const entry of suite.tests) {
    await t.test(entry.name, async () => {
      try {
        await entry.fn()
      } finally {
        for (const afterFn of suite.afterEachHooks) {
          await afterFn()
        }
      }
    })
  }
})
