import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface RegisteredTest {
  fn: () => unknown
  name: string
}

const HARNESS_KEY = Symbol.for('vowen.test.ciGatesRunVitest')

const registeredTests: RegisteredTest[] = []
;(globalThis as Record<PropertyKey, unknown>)[HARNESS_KEY] = registeredTests

const TARGET_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../../../template/base/universal/test/vowen/unit/ci/gates/run.test.mts',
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
      if (
        context.parentURL?.split('?')[0] === TARGET_URL &&
        specifier === 'vitest'
      ) {
        return { shortCircuit: true, url: 'mock:ci-gates-run-vitest' }
      }
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      if (url === 'mock:ci-gates-run-vitest') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            import assert from 'node:assert/strict'
            const tests = globalThis[Symbol.for('vowen.test.ciGatesRunVitest')]
            export function describe(suiteName, fn) {
              void suiteName
              fn()
            }
            export function it(name, fn) {
              tests.push({ name, fn })
            }
            it.each = rows => (name, fn) => {
              rows.forEach((row, index) => {
                tests.push({
                  name: name + ' #' + String(index),
                  fn: () => (Array.isArray(row) ? fn(...row) : fn(row)),
                })
              })
            }
            export function expect(received) {
              return {
                toBe(expected) {
                  assert.equal(received, expected)
                },
                toEqual(expected) {
                  assert.deepEqual(received, expected)
                },
                toThrow(pattern) {
                  assert.throws(
                    () => received(),
                    pattern === undefined ? undefined : pattern instanceof RegExp ? pattern : new RegExp(String(pattern).replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&')),
                  )
                },
                not: {
                  toThrow() {
                    assert.doesNotThrow(() => received())
                  },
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

test('executes all CI gates unit tests cleanly', async () => {
  ensureHooks()
  registeredTests.length = 0

  await import(TARGET_URL)
  assert.equal(registeredTests.length, 29)

  for (const entry of registeredTests) {
    await entry.fn()
  }
})
