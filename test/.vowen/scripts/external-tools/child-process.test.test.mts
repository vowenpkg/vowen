import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface RegisteredSuite {
  name: string
  tests: Array<{ name: string; fn: () => Promise<void> | void }>
}

const SUITES_KEY = Symbol.for('vowen.test.vitestShimSuites')
const suites: RegisteredSuite[] = []
;(globalThis as Record<PropertyKey, unknown>)[SUITES_KEY] = suites

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:vitest-shim') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import assert from 'node:assert/strict'
          const suites = globalThis[Symbol.for('vowen.test.vitestShimSuites')]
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

          export function describe(name, fn) {
            const suite = { name, tests: [] }
            suites.push(suite)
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
              toEqual(expected) {
                assert.deepEqual(actual, expected)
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
        '/.vowen/scripts/external-tools/child-process.test.mts',
      )
    ) {
      return { shortCircuit: true, url: 'mock:vitest-shim' }
    }
    return nextResolve(specifier, context)
  },
})

test('executes child-process.test.mts vitest suite cleanly under node:test', async t => {
  t.after(() => hooks.deregister())
  suites.length = 0

  await import('../../../../.vowen/scripts/external-tools/child-process.test.mts')

  assert.equal(suites.length, 1)
  const suite = suites[0]!
  assert.equal(suite.name, 'external tools process helper')
  assert.equal(suite.tests.length, 3)

  for (const entry of suite.tests) {
    await t.test(entry.name, async () => {
      await entry.fn()
    })
  }
})
