import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface VitestSuite {
  name: string
  tests: Array<{ fn: () => Promise<void> | void; name: string }>
}

interface VitestShimState {
  afterEach: Array<() => Promise<void> | void>
  globals: Map<string, { hadOwn: boolean; value: unknown }>
  suites: VitestSuite[]
}

const STATE_KEY = Symbol.for('vowen.test.researchingRecency.httpTestVitestShim')
const state: VitestShimState = {
  afterEach: [],
  globals: new Map(),
  suites: [],
}
;(globalThis as Record<PropertyKey, unknown>)[STATE_KEY] = state

function restoreStubbedGlobals(): void {
  const globalRecord = globalThis as Record<string, unknown>
  for (const [key, entry] of state.globals) {
    if (entry.hadOwn) {
      globalRecord[key] = entry.value
    } else {
      delete globalRecord[key]
    }
  }
  state.globals.clear()
}

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:vitest-shim-researching-recency-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import assert from 'node:assert/strict'

          const state = globalThis[Symbol.for('vowen.test.researchingRecency.httpTestVitestShim')]
          let currentSuite = null

          function isRecord(value) {
            return typeof value === 'object' && value !== null
          }

          function assertMatchesObject(actual, expected) {
            assert.equal(isRecord(actual), true)
            for (const [key, value] of Object.entries(expected)) {
              assert.deepEqual(actual[key], value)
            }
          }

          function createMockFn(defaultImpl) {
            const queue = []
            let fallbackImpl = defaultImpl
            const fn = (...args) => {
              fn.mock.calls.push(args)
              const impl = queue.length > 0 ? queue.shift() : fallbackImpl
              return impl ? impl(...args) : undefined
            }
            fn.mock = { calls: [] }
            fn.mockResolvedValueOnce = value => {
              queue.push(async () => value)
              return fn
            }
            fn.mockResolvedValue = value => {
              fallbackImpl = async () => value
              return fn
            }
            return fn
          }

          export const vi = {
            fn: createMockFn,
            stubGlobal(name, value) {
              const globalRecord = globalThis
              if (!state.globals.has(name)) {
                state.globals.set(name, {
                  hadOwn: Object.hasOwn(globalRecord, name),
                  value: globalRecord[name],
                })
              }
              globalRecord[name] = value
            },
            unstubAllGlobals() {
              const globalRecord = globalThis
              for (const [key, entry] of state.globals) {
                if (entry.hadOwn) {
                  globalRecord[key] = entry.value
                } else {
                  delete globalRecord[key]
                }
              }
              state.globals.clear()
            },
          }

          export function afterEach(fn) {
            state.afterEach.push(fn)
          }

          export function describe(name, fn) {
            const suite = { name, tests: [] }
            state.suites.push(suite)
            const prev = currentSuite
            currentSuite = suite
            try {
              fn()
            } finally {
              currentSuite = prev
            }
          }

          export function it(name, fn) {
            currentSuite.tests.push({ name, fn })
          }

          export function expect(actual) {
            return {
              not: {
                toHaveBeenCalled() {
                  assert.equal(actual.mock.calls.length, 0)
                },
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
              resolves: {
                async toEqual(expected) {
                  const resolved = await actual
                  assert.deepEqual(resolved, expected)
                },
              },
              toBe(expected) {
                assert.strictEqual(actual, expected)
              },
              toMatchObject(expected) {
                assertMatchesObject(actual, expected)
              },
            }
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
        '/.vowen/scripts/researching-recency/lib/sources/http.test.mts',
      )
    ) {
      return {
        shortCircuit: true,
        url: 'mock:vitest-shim-researching-recency-http',
      }
    }
    return nextResolve(specifier, context)
  },
})

test('executes .vowen/scripts/researching-recency/lib/sources/http.test.mts vitest suite under node:test', async t => {
  t.after(() => {
    restoreStubbedGlobals()
    hooks.deregister()
  })
  state.suites.length = 0
  state.afterEach.length = 0

  await import('../../../../../../.vowen/scripts/researching-recency/lib/sources/http.test.mts')

  assert.equal(state.suites.length, 1)
  const suite = state.suites[0]!
  assert.equal(suite.name, 'source HTTP transport')
  assert.equal(suite.tests.length, 3)

  for (const entry of suite.tests) {
    await t.test(entry.name, async () => {
      try {
        await entry.fn()
      } finally {
        for (const hook of state.afterEach) {
          await hook()
        }
        restoreStubbedGlobals()
      }
    })
  }
})
