import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface RegisteredTest {
  fn: () => Promise<void> | void
  name: string
}

interface KeychainTestState {
  keychainMode:
    | 'real'
    | 'missing-commands'
    | 'unexpected-resolve'
    | 'non-error-reject'
  tests: RegisteredTest[]
}

const MOCK_KEY = Symbol.for('vowen.test.templateKeychainTestMocks')

const state: KeychainTestState = {
  keychainMode: 'real',
  tests: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const TARGET_URL = new URL(
  '../../../../../../../../../../template/base/universal/test/vowen/unit/registry/apple/ci/keychain.test.mts',
  import.meta.url,
).href

const KEYCHAIN_REAL_URL = new URL(
  '../../../../../../../../../../.vowen/scripts/registry/apple/ci/keychain.mts',
  import.meta.url,
).href

const APPLE_SIGN_REAL_URL = new URL(
  '../../../../../../../../../../.vowen/scripts/apple/sign.mts',
  import.meta.url,
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    const parentBase = context.parentURL?.split('?')[0]
    if (parentBase === TARGET_URL) {
      if (specifier === 'vitest') {
        return { shortCircuit: true, url: 'mock:vitest-apple-keychain-test' }
      }
      if (
        specifier ===
        '../../../../../../../../../.vowen/scripts/registry/apple/ci/keychain.mts'
      ) {
        return {
          shortCircuit: true,
          url: 'mock:apple-keychain-subject',
        }
      }
    }
    if (
      parentBase === KEYCHAIN_REAL_URL &&
      specifier === '../../../apple-sign.mts'
    ) {
      return { shortCircuit: true, url: APPLE_SIGN_REAL_URL }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const baseUrl = url.split('?')[0]
    if (baseUrl === 'mock:vitest-apple-keychain-test') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import assert from 'node:assert/strict'

          const state = globalThis[Symbol.for('vowen.test.templateKeychainTestMocks')]
          const ANY_SYMBOL = Symbol.for('vowen.test.vitestAny')

          function isAsymmetricAny(value) {
            return (
              typeof value === 'object' &&
              value !== null &&
              value[ANY_SYMBOL] !== undefined
            )
          }

          function matchesExpected(actual, expected) {
            if (isAsymmetricAny(expected)) {
              const ctor = expected[ANY_SYMBOL]
              if (ctor === String) return typeof actual === 'string'
              if (ctor === Number) return typeof actual === 'number'
              if (ctor === Boolean) return typeof actual === 'boolean'
              return actual instanceof ctor
            }
            if (Array.isArray(expected)) {
              if (!Array.isArray(actual) || actual.length !== expected.length) {
                return false
              }
              return expected.every((item, index) => matchesExpected(actual[index], item))
            }
            if (
              typeof expected === 'object' &&
              expected !== null &&
              typeof actual === 'object' &&
              actual !== null
            ) {
              const expectedKeys = Object.keys(expected)
              const actualKeys = Object.keys(actual)
              if (expectedKeys.length !== actualKeys.length) {
                return false
              }
              return expectedKeys.every(
                key =>
                  Object.prototype.hasOwnProperty.call(actual, key) &&
                  matchesExpected(actual[key], expected[key]),
              )
            }
            return Object.is(actual, expected)
          }

          export function test(name, fn) {
            state.tests.push({ name, fn })
          }

          test.each = function each(cases) {
            return (template, fn) => {
              for (const row of cases) {
                let index = 0
                const name = template.replace(/%s/g, () => String(row[index++]))
                state.tests.push({ name, fn: () => fn(...row) })
              }
            }
          }

          function checkAssertions(actual, negated = false) {
            return {
              toBe(expected) {
                assert.strictEqual(actual, expected)
              },
              toEqual(expected) {
                assert.deepStrictEqual(actual, expected)
              },
              toHaveLength(expected) {
                assert.equal(actual?.length, expected)
              },
              toBeTypeOf(expected) {
                assert.equal(typeof actual, expected)
              },
              toBeInstanceOf(expected) {
                assert.ok(actual instanceof expected)
              },
              toContain(expected) {
                const contains =
                  typeof actual === 'string' || Array.isArray(actual)
                    ? actual.includes(expected)
                    : false
                assert.equal(contains, !negated)
              },
              toContainEqual(expected) {
                assert.ok(Array.isArray(actual))
                const found = actual.some(item => matchesExpected(item, expected))
                assert.equal(found, !negated)
              },
            }
          }

          export function expect(actual) {
            return {
              ...checkAssertions(actual, false),
              not: checkAssertions(actual, true),
              resolves: {
                async toBe(expected) {
                  assert.strictEqual(await actual, expected)
                },
              },
              rejects: {
                async toThrow(expected) {
                  let threw = false
                  let caught
                  try {
                    await actual
                  } catch (error) {
                    threw = true
                    caught = error
                  }
                  assert.ok(threw, 'Expected promise to reject')
                  if (typeof expected === 'string') {
                    assert.ok(
                      caught instanceof Error && caught.message.includes(expected),
                      \`Expected error message to include \${JSON.stringify(expected)}, got \${String(caught)}\`,
                    )
                  } else if (expected instanceof RegExp) {
                    assert.ok(
                      caught instanceof Error && expected.test(caught.message),
                    )
                  }
                },
              },
            }
          }

          expect.any = function any(ctor) {
            return { [ANY_SYMBOL]: ctor }
          }
        `,
      }
    }
    if (baseUrl === 'mock:apple-keychain-subject') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.templateKeychainTestMocks')]
          const real = await import(${JSON.stringify(KEYCHAIN_REAL_URL)})

          export async function withTemporaryAppleKeychain(config, callback) {
            if (state.keychainMode === 'real') {
              return real.withTemporaryAppleKeychain(config, callback)
            }
            if (state.keychainMode === 'missing-commands') {
              return callback('0123456789ABCDEF0123456789ABCDEF01234567')
            }
            if (state.keychainMode === 'non-error-reject') {
              throw 'non-error-rejection'
            }
            if (config.runPrivate) {
              await config.runPrivate('security', ['create-keychain', '-p', 'pw', '/tmp/fake.keychain-db'], '/tmp')
            }
            if (config.capture) {
              await config.capture('security', ['list-keychains', '-d', 'user'], '/tmp')
            }
            return callback('0123456789ABCDEF0123456789ABCDEF01234567')
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

await import(TARGET_URL)

test('executes all template apple keychain vitest cases against real implementation', async t => {
  state.keychainMode = 'real'
  assert.equal(state.tests.length, 17)
  for (const entry of state.tests) {
    await t.test(entry.name, async () => {
      await entry.fn()
    })
  }
})

test('exercises defensive failure and sentinel branches in keychain.test.mts', async t => {
  state.keychainMode = 'missing-commands'
  t.after(() => {
    state.keychainMode = 'real'
  })

  await t.test(
    'requireValue throws when expected command is missing',
    async () => {
      await assert.rejects(
        async () => state.tests[0]!.fn(),
        /Expected a keychain creation command\./,
      )
    },
  )

  state.keychainMode = 'unexpected-resolve'
  for (const index of [3, 10, 11, 12, 13]) {
    const entry = state.tests[index]!
    await t.test(`defensive failure sentinel: ${entry.name}`, async () => {
      await assert.rejects(async () => entry.fn())
    })
  }

  state.keychainMode = 'non-error-reject'
  await t.test(
    'non-error rejection fails toBeInstanceOf(Error) guard',
    async () => {
      await assert.rejects(
        async () => state.tests[12]!.fn(),
        assert.AssertionError,
      )
    },
  )
})
