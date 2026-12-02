import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface RegisteredTest {
  fn: () => unknown
  name: string
}

const HARNESS_KEY = Symbol.for('vowen.test.boundedReaderVitest')

const registeredTests: RegisteredTest[] = []
;(globalThis as Record<PropertyKey, unknown>)[HARNESS_KEY] = registeredTests

const TARGET_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../../template/base/universal/test/vowen/unit/ai/bounded-reader.test.mts',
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
        return { shortCircuit: true, url: 'mock:bounded-reader-vitest' }
      }
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      if (url === 'mock:bounded-reader-vitest') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            import assert from 'node:assert/strict'
            const tests = globalThis[Symbol.for('vowen.test.boundedReaderVitest')]
            const stubbedGlobals = new Map()
            export function describe(suiteName, fn) {
              void suiteName
              fn()
            }
            export function test(name, fn) {
              tests.push({ name, fn })
            }
            export const vi = {
              fn(impl) {
                return (...args) => impl(...args)
              },
              stubGlobal(key, value) {
                if (!stubbedGlobals.has(key)) {
                  stubbedGlobals.set(key, {
                    existed: Object.prototype.hasOwnProperty.call(globalThis, key),
                    value: globalThis[key],
                  })
                }
                globalThis[key] = value
              },
              unstubAllGlobals() {
                for (const [key, saved] of stubbedGlobals.entries()) {
                  if (saved.existed) {
                    globalThis[key] = saved.value
                  } else {
                    delete globalThis[key]
                  }
                }
                stubbedGlobals.clear()
              },
            }
            function makeMatchers(received) {
              return {
                toBe(expected) {
                  assert.equal(received, expected)
                },
                toEqual(expected) {
                  assert.deepEqual(received, expected)
                },
                toBeUndefined() {
                  assert.equal(received, undefined)
                },
                toThrow(pattern) {
                  assert.throws(
                    () => received(),
                    pattern === undefined ? undefined : pattern instanceof RegExp ? pattern : new RegExp(String(pattern).replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&')),
                  )
                },
                resolves: {
                  async toBe(expected) {
                    assert.equal(await received, expected)
                  },
                  async toEqual(expected) {
                    assert.deepEqual(await received, expected)
                  },
                  async toBeUndefined() {
                    assert.equal(await received, undefined)
                  },
                },
                rejects: {
                  async toThrow(pattern) {
                    await assert.rejects(
                      () => Promise.resolve(received),
                      pattern === undefined ? undefined : pattern instanceof RegExp ? pattern : new RegExp(String(pattern).replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&')),
                    )
                  },
                },
              }
            }
            export function expect(received) {
              return makeMatchers(received)
            }
          `,
        }
      }
      return nextLoad(url, context)
    },
  })
}

test('executes all bounded-reader unit tests cleanly', async () => {
  ensureHooks()
  registeredTests.length = 0

  await import(TARGET_URL)
  assert.equal(registeredTests.length, 4)

  for (const entry of registeredTests) {
    await entry.fn()
  }
})
