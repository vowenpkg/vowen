import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface RegisteredSuite {
  name: string
  tests: Array<{ name: string; fn: () => Promise<void> | void }>
}

const SUITES_KEY = Symbol.for('vowen.test.objectPredicatesVitestShimSuites')
const suites: RegisteredSuite[] = []
;(globalThis as Record<PropertyKey, unknown>)[SUITES_KEY] = suites

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:vitest-object-predicates-shim') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import assert from 'node:assert/strict'
          const suites = globalThis[Symbol.for('vowen.test.objectPredicatesVitestShimSuites')]
          let currentSuite = null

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
              toBe(expected) {
                assert.equal(actual, expected)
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
        '/.vowen/scripts/external-tools/object-predicates.test.mts',
      )
    ) {
      return {
        shortCircuit: true,
        url: 'mock:vitest-object-predicates-shim',
      }
    }
    return nextResolve(specifier, context)
  },
})

test('executes object-predicates.test.mts vitest suite cleanly under node:test', async t => {
  t.after(() => {
    delete (globalThis as Record<PropertyKey, unknown>)[SUITES_KEY]
    hooks.deregister()
  })
  suites.length = 0

  await import('../../../../.vowen/scripts/external-tools/object-predicates.test.mts')

  assert.equal(suites.length, 1)
  const suite = suites[0]!
  assert.equal(suite.name, 'isObject')
  assert.equal(suite.tests.length, 2)

  for (const entry of suite.tests) {
    await t.test(entry.name, async () => {
      await entry.fn()
    })
  }
})
