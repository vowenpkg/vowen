import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface RegisteredTest {
  fn: () => unknown
  name: string
}

const HARNESS_KEY = Symbol.for('vowen.test.keychainPlatformsVitest')

const registeredTests: RegisteredTest[] = []
;(globalThis as Record<PropertyKey, unknown>)[HARNESS_KEY] = registeredTests

const TARGET_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../../../template/base/universal/test/vowen/unit/auth/keychain/platforms.test.mts',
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
        return { shortCircuit: true, url: 'mock:keychain-platforms-vitest' }
      }
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      if (url === 'mock:keychain-platforms-vitest') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            import assert from 'node:assert/strict'
            const tests = globalThis[Symbol.for('vowen.test.keychainPlatformsVitest')]
            export function describe(suiteName, fn) {
              void suiteName
              fn()
            }
            export function test(name, fn) {
              tests.push({ name, fn })
            }
            export function expect(received) {
              return {
                toBe(expected) {
                  assert.equal(received, expected)
                },
                toEqual(expected) {
                  assert.deepEqual(received, expected)
                },
                toContain(expected) {
                  assert.ok(String(received).includes(expected))
                },
                not: {
                  toContain(unexpected) {
                    assert.equal(String(received).includes(unexpected), false)
                  },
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

test('executes all keychain platform unit tests cleanly', async () => {
  ensureHooks()
  registeredTests.length = 0

  await import(TARGET_URL)
  assert.equal(registeredTests.length, 6)

  for (const entry of registeredTests) {
    await entry.fn()
  }
})
