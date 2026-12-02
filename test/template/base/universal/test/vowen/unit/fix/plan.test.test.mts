import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TARGET_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../../template/base/universal/test/vowen/unit/fix/plan.test.mts',
      import.meta.url,
    ),
  ),
).href

const REGISTRY_KEY = Symbol.for('vowen.test.vitestShim.fixPlan')

interface TestEntry {
  name: string
  fn: () => void | Promise<void>
}

const tests: TestEntry[] = []
;(globalThis as Record<PropertyKey, unknown>)[REGISTRY_KEY] = tests

const MOCK_VITEST_URL = 'mock:vitest-fix-plan'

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
          const entries = globalThis[Symbol.for('vowen.test.vitestShim.fixPlan')]
          function formatName(template, args) {
            let index = 0
            return template.replace(/%[sj]/g, token => {
              const value = args[index++]
              return token === '%j' ? JSON.stringify(value) : String(value)
            })
          }
          export function test(name, fn) {
            entries.push({ name, fn })
          }
          test.each = function each(cases) {
            return function registerEach(nameTemplate, fn) {
              for (const row of cases) {
                const args = Array.isArray(row) ? row : [row]
                entries.push({
                  name: formatName(nameTemplate, args),
                  fn: () => fn(...args),
                })
              }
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
              toThrow(expected) {
                if (expected === undefined) {
                  assert.throws(actual)
                  return
                }
                assert.throws(actual, expected)
              },
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

await import(TARGET_URL)

for (const entry of tests) {
  test(entry.name, entry.fn)
}
