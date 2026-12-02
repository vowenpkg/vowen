import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface RegisteredState {
  afterEach: Array<() => Promise<void> | void>
  suites: Array<{
    name: string
    tests: Array<{ name: string; fn: () => Promise<void> | void }>
  }>
}

const STATE_KEY = Symbol.for('vowen.test.processChildProcessVitestShim')
const state: RegisteredState = { afterEach: [], suites: [] }
;(globalThis as Record<PropertyKey, unknown>)[STATE_KEY] = state

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:vitest-shim-process-child') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import assert from 'node:assert/strict'
          const state = globalThis[Symbol.for('vowen.test.processChildProcessVitestShim')]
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

          it.skipIf = condition => (name, fn) => {
            if (!condition) {
              it(name, fn)
            }
          }

          export function expect(actual) {
            return {
              toBe(expected) {
                assert.strictEqual(actual, expected)
              },
              toBeNull() {
                assert.strictEqual(actual, null)
              },
              toBeUndefined() {
                assert.strictEqual(actual, undefined)
              },
              toEqual(expected) {
                assert.deepEqual(actual, expected)
              },
              toMatchObject(expected) {
                assertMatchesObject(actual, expected)
              },
              resolves: {
                async toMatchObject(expected) {
                  const resolved = await actual
                  assertMatchesObject(resolved, expected)
                },
              },
              rejects: {
                async toMatchObject(expected) {
                  await assert.rejects(actual, err => {
                    assertMatchesObject(err, expected)
                    return true
                  })
                },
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
        '/.vowen/scripts/process/child-process.test.mts',
      )
    ) {
      return { shortCircuit: true, url: 'mock:vitest-shim-process-child' }
    }
    return nextResolve(specifier, context)
  },
})

test('executes .vowen/scripts/process/child-process.test.mts vitest suite under node:test', async t => {
  t.after(() => hooks.deregister())
  state.suites.length = 0
  state.afterEach.length = 0

  await import('../../../../.vowen/scripts/process/child-process.test.mts')

  assert.equal(state.suites.length, 1)
  const suite = state.suites[0]!
  assert.equal(suite.name, 'Vowen child processes')
  assert.equal(suite.tests.length, 7)

  for (const entry of suite.tests) {
    await t.test(entry.name, async () => {
      try {
        await entry.fn()
      } finally {
        for (const hook of state.afterEach) {
          await hook()
        }
      }
    })
  }
})
