import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface CollectedVitestCase {
  fn: () => Promise<void> | void
  name: string
}

const VITEST_SHIM_KEY = Symbol.for('vowen.test.vitestShimCases')
const collectedCases: CollectedVitestCase[] = []
;(globalThis as Record<PropertyKey, unknown>)[VITEST_SHIM_KEY] = collectedCases

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:vitest-shim') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import assert from 'node:assert/strict'
          const cases = globalThis[Symbol.for('vowen.test.vitestShimCases')]
          export function describe(_name, fn) {
            fn()
          }
          export function it(name, fn) {
            cases.push({ name, fn })
          }
          export function expect(actual) {
            return {
              toEqual(expected) {
                assert.deepEqual(actual, expected)
              },
              toContain(item) {
                assert.ok(
                  Array.isArray(actual)
                    ? actual.includes(item)
                    : String(actual).includes(String(item)),
                  'Expected ' + JSON.stringify(actual) + ' to contain ' + JSON.stringify(item),
                )
              },
              rejects: {
                async toThrow(expected) {
                  await assert.rejects(actual, expected)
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
      context.parentURL?.endsWith(
        '/.vowen/scripts/ai-lint-fix/runtime.test.mts',
      ) &&
      specifier === 'vitest'
    ) {
      return {
        shortCircuit: true,
        url: 'mock:vitest-shim',
      }
    }
    return nextResolve(specifier, context)
  },
})

await import('../../../../.vowen/scripts/ai-lint-fix/runtime.test.mts')

test('ai-lint-fix runtime.test.mts vitest suite executes and passes all cases', async t => {
  t.after(() => {
    hooks.deregister()
  })

  assert.equal(collectedCases.length, 3)
  for (const testCase of collectedCases) {
    await t.test(testCase.name, testCase.fn)
  }
})
