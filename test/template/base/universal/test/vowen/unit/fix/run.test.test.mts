import { registerHooks } from 'node:module'
import { afterEach, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TARGET_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../../template/base/universal/test/vowen/unit/fix/run.test.mts',
      import.meta.url,
    ),
  ),
).href

const REGISTRY_KEY = Symbol.for('vowen.test.vitestShim.fixRun')

interface TestEntry {
  name: string
  fn: () => void | Promise<void>
}

interface RegistryState {
  afterEachHooks: Array<() => void | Promise<void>>
  tests: TestEntry[]
}

const state: RegistryState = {
  afterEachHooks: [],
  tests: [],
}
;(globalThis as Record<PropertyKey, unknown>)[REGISTRY_KEY] = state

const MOCK_VITEST_URL = 'mock:vitest-fix-run'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL && specifier === 'vitest') {
      return { shortCircuit: true, url: MOCK_VITEST_URL }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === MOCK_VITEST_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import assert from 'node:assert/strict'
          const state = globalThis[Symbol.for('vowen.test.vitestShim.fixRun')]
          const OBJECT_CONTAINING = Symbol('objectContaining')
          export function afterEach(fn) {
            state.afterEachHooks.push(fn)
          }
          export function test(name, fn) {
            state.tests.push({ name, fn })
          }
          function isDeepMatch(actual, expected) {
            if (expected && typeof expected === 'object' && OBJECT_CONTAINING in expected) {
              if (!actual || typeof actual !== 'object') {
                return false
              }
              const subset = expected[OBJECT_CONTAINING]
              return Object.entries(subset).every(([key, value]) =>
                isDeepMatch(actual[key], value),
              )
            }
            try {
              assert.deepStrictEqual(actual, expected)
              return true
            } catch {
              return false
            }
          }
          export function expect(actual) {
            return {
              toBe(expected) {
                assert.strictEqual(actual, expected)
              },
              toEqual(expected) {
                assert.deepStrictEqual(actual, expected)
              },
              toContainEqual(expected) {
                assert.ok(
                  Array.isArray(actual) && actual.some(item => isDeepMatch(item, expected)),
                  \`Expected array to contain matching item\`,
                )
              },
              toHaveBeenCalledTimes(count) {
                assert.strictEqual(actual.mockCalls.length, count)
              },
              toThrow(expected) {
                assert.throws(actual, expected)
              },
              not: {
                toHaveBeenCalled() {
                  assert.strictEqual(actual.mockCalls.length, 0)
                },
              },
              rejects: {
                async toBe(expected) {
                  let rejected = false
                  let caught
                  try {
                    await actual
                  } catch (error) {
                    rejected = true
                    caught = error
                  }
                  assert.ok(rejected, 'Expected promise to reject')
                  assert.strictEqual(caught, expected)
                },
              },
            }
          }
          expect.objectContaining = function objectContaining(partial) {
            return { [OBJECT_CONTAINING]: partial }
          }
          export const vi = {
            fn(impl) {
              const onceQueue = []
              let persistent
              const mockCalls = []
              function spy(...args) {
                mockCalls.push(args)
                if (onceQueue.length > 0) {
                  return onceQueue.shift()(...args)
                }
                if (persistent) {
                  return persistent(...args)
                }
                if (impl) {
                  return impl(...args)
                }
                return undefined
              }
              spy.mockCalls = mockCalls
              spy.mockResolvedValueOnce = value => {
                onceQueue.push(() => Promise.resolve(value))
                return spy
              }
              spy.mockResolvedValue = value => {
                persistent = () => Promise.resolve(value)
                return spy
              }
              spy.mockRejectedValue = err => {
                persistent = () => Promise.reject(err)
                return spy
              }
              return spy
            },
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

await import(TARGET_URL)

for (const hook of state.afterEachHooks) {
  afterEach(hook)
}

for (const entry of state.tests) {
  test(entry.name, entry.fn)
}
