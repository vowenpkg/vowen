import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface RegisteredTest {
  fn: () => unknown
  name: string
}

interface OtpHarnessState {
  beforeEachCallbacks: Array<() => unknown>
  modules: {
    childProcess: Record<string, (...args: unknown[]) => unknown>
    onePasswordRequest: Record<string, (...args: unknown[]) => unknown>
    pathsAuth: Record<string, (...args: unknown[]) => unknown>
    profileStorage: Record<string, (...args: unknown[]) => unknown>
  }
  tests: RegisteredTest[]
}

const HARNESS_KEY = Symbol.for('vowen.test.otpBindingsHarness')

const harnessState: OtpHarnessState = {
  beforeEachCallbacks: [],
  modules: {
    childProcess: {},
    onePasswordRequest: {},
    pathsAuth: {},
    profileStorage: {},
  },
  tests: [],
}

;(globalThis as Record<PropertyKey, unknown>)[HARNESS_KEY] = harnessState

const TARGET_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../../../template/base/universal/test/vowen/unit/auth/otp/bindings.test.mts',
      import.meta.url,
    ),
  ),
).href

const BINDINGS_SOURCE_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../../../.vowen/scripts/auth/otp/bindings.mts',
      import.meta.url,
    ),
  ),
).href

const PATHS_AUTH_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../../../.vowen/scripts/paths/auth.mts',
      import.meta.url,
    ),
  ),
).href

const PROFILE_STORAGE_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../../../.vowen/scripts/auth/profile/storage.mts',
      import.meta.url,
    ),
  ),
).href

const CHILD_PROCESS_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../../../.vowen/scripts/process/child-process.mts',
      import.meta.url,
    ),
  ),
).href

const ONE_PASSWORD_REQUEST_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../../../.vowen/scripts/auth/one-password/request.mts',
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
      const parent = context.parentURL?.split('?')[0]
      if (parent === TARGET_URL && specifier === 'vitest') {
        return { shortCircuit: true, url: 'mock:otp-bindings-vitest' }
      }
      if (parent === TARGET_URL || parent === BINDINGS_SOURCE_URL) {
        const resolved = nextResolve(specifier, context)
        const cleanUrl = resolved.url.split('?')[0]
        if (cleanUrl === PATHS_AUTH_URL) {
          return { shortCircuit: true, url: 'mock:otp-paths-auth' }
        }
        if (cleanUrl === PROFILE_STORAGE_URL) {
          return { shortCircuit: true, url: 'mock:otp-profile-storage' }
        }
        if (cleanUrl === CHILD_PROCESS_URL) {
          return { shortCircuit: true, url: 'mock:otp-child-process' }
        }
        if (cleanUrl === ONE_PASSWORD_REQUEST_URL) {
          return { shortCircuit: true, url: 'mock:otp-one-password-request' }
        }
        return resolved
      }
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      if (url === 'mock:otp-paths-auth') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            const state = globalThis[Symbol.for('vowen.test.otpBindingsHarness')]
            export const credentialOtpBindingsPath = (...args) =>
              state.modules.pathsAuth.credentialOtpBindingsPath(...args)
            export const credentialProfileDirectory = (...args) =>
              state.modules.pathsAuth.credentialProfileDirectory(...args)
          `,
        }
      }
      if (url === 'mock:otp-profile-storage') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            const state = globalThis[Symbol.for('vowen.test.otpBindingsHarness')]
            export const readCredentialMetadata = (...args) =>
              state.modules.profileStorage.readCredentialMetadata(...args)
            export const writeCredentialMetadataUnlocked = (...args) =>
              state.modules.profileStorage.writeCredentialMetadataUnlocked(...args)
            export const withCredentialMetadataLock = (...args) =>
              state.modules.profileStorage.withCredentialMetadataLock(...args)
          `,
        }
      }
      if (url === 'mock:otp-child-process') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            const state = globalThis[Symbol.for('vowen.test.otpBindingsHarness')]
            export const spawnSync = (...args) =>
              state.modules.childProcess.spawnSync(...args)
          `,
        }
      }
      if (url === 'mock:otp-one-password-request') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            const state = globalThis[Symbol.for('vowen.test.otpBindingsHarness')]
            export const withOnePasswordRead = (...args) =>
              state.modules.onePasswordRequest.withOnePasswordRead(...args)
          `,
        }
      }
      if (url === 'mock:otp-bindings-vitest') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            import assert from 'node:assert/strict'
            const state = globalThis[Symbol.for('vowen.test.otpBindingsHarness')]
            const OBJECT_CONTAINING = Symbol('objectContaining')
            function matchesExpected(actual, expected) {
              if (expected && typeof expected === 'object' && expected[OBJECT_CONTAINING]) {
                assert.equal(typeof actual, 'object')
                assert.notEqual(actual, null)
                for (const [k, v] of Object.entries(expected.partial)) {
                  assert.deepEqual(actual[k], v)
                }
                return
              }
              assert.deepEqual(actual, expected)
            }
            export function beforeEach(fn) {
              state.beforeEachCallbacks.push(fn)
            }
            export function describe(suiteName, fn) {
              void suiteName
              fn()
            }
            export function test(name, fn) {
              state.tests.push({ name, fn })
            }
            test.each = rows => (name, fn) => {
              rows.forEach((row, index) => {
                const label = name.replace('%#', String(index))
                state.tests.push({
                  name: label,
                  fn: () => (Array.isArray(row) ? fn(...row) : fn(row)),
                })
              })
            }
            export const vi = {
              hoisted(fn) {
                return fn()
              },
              mock(_modulePromise, factory) {
                const exports = factory()
                if ('credentialOtpBindingsPath' in exports) {
                  state.modules.pathsAuth = exports
                } else if ('readCredentialMetadata' in exports) {
                  state.modules.profileStorage = exports
                } else if ('spawnSync' in exports) {
                  state.modules.childProcess = exports
                } else if ('withOnePasswordRead' in exports) {
                  state.modules.onePasswordRequest = exports
                }
              },
              fn() {
                let impl = () => undefined
                const calls = []
                const mockFn = (...args) => {
                  calls.push(args)
                  return impl(...args)
                }
                mockFn.mock = { calls }
                mockFn.mockReset = () => {
                  calls.length = 0
                  impl = () => undefined
                  return mockFn
                }
                mockFn.mockImplementation = nextImpl => {
                  impl = nextImpl
                  return mockFn
                }
                mockFn.mockReturnValue = value => {
                  impl = () => value
                  return mockFn
                }
                return mockFn
              },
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
                  assert.ok(received.includes(expected))
                },
                toHaveLength(expected) {
                  assert.equal(received.length, expected)
                },
                toHaveBeenCalledExactlyOnceWith(...expectedArgs) {
                  assert.equal(received.mock.calls.length, 1)
                  const actualArgs = received.mock.calls[0]
                  assert.equal(actualArgs.length, expectedArgs.length)
                  for (let i = 0; i < expectedArgs.length; i += 1) {
                    matchesExpected(actualArgs[i], expectedArgs[i])
                  }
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
                  async toMatchObject(expected) {
                    let caught
                    try {
                      await received
                    } catch (err) {
                      caught = err
                    }
                    assert.ok(caught !== undefined, 'Expected promise to reject')
                    for (const [k, v] of Object.entries(expected)) {
                      assert.deepEqual(caught[k], v)
                    }
                  },
                },
              }
            }
            expect.objectContaining = partial => ({
              [OBJECT_CONTAINING]: true,
              partial,
            })
          `,
        }
      }
      return nextLoad(url, context)
    },
  })
}

test('executes all 1Password OTP binding unit tests cleanly', async () => {
  ensureHooks()
  harnessState.beforeEachCallbacks.length = 0
  harnessState.tests.length = 0

  await import(TARGET_URL)
  assert.equal(harnessState.tests.length, 7)

  for (const entry of harnessState.tests) {
    for (const hook of harnessState.beforeEachCallbacks) {
      await hook()
    }
    await entry.fn()
  }
})
