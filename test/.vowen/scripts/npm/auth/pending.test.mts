import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { withEnv } from '../../../../../.vowen/scripts/env/rewire.mts'
import type { NpmLoginCoordinatorOptions } from '../../../../../.vowen/scripts/npm/auth/pending.mts'

const MOCK_KEY = Symbol.for('vowen.test.npmAuthPendingMocks')

interface PendingMockState {
  win32: boolean
  selectionResult:
    | { browserId: string; account: string | undefined }
    | undefined
  selectionCalls: unknown[]
  coordinateCalls: Array<{ key: string | undefined; options: unknown }>
  coordinateHandler: <T>(
    key: string | undefined,
    operation: () => Promise<T>,
    options: unknown,
  ) => Promise<T>
}

const mockState: PendingMockState = {
  win32: false,
  selectionResult: undefined,
  selectionCalls: [],
  coordinateCalls: [],
  coordinateHandler: async (_key, operation) => await operation(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const resolveUrl = (relativePath: string) =>
  pathToFileURL(fileURLToPath(new URL(relativePath, import.meta.url))).href

const TARGET_URL = resolveUrl(
  '../../../../../.vowen/scripts/npm/auth/pending.mts',
)
const PLATFORM_URL = resolveUrl(
  '../../../../../.vowen/scripts/constants/platform.mts',
)
const PROMPT_CLIENT_URL = resolveUrl(
  '../../../../../.vowen/scripts/auth/keychain/prompt/client.mts',
)
const SELECTION_URL = resolveUrl(
  '../../../../../.vowen/scripts/npm/browser/selection.mts',
)

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:pending-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthPendingMocks')]
          export function isWin32() {
            return state.win32
          }
        `,
      }
    }
    if (url === 'mock:pending-prompt-client') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthPendingMocks')]
          export async function coordinateCredentialKeychainOperation(key, operation, options) {
            state.coordinateCalls.push({ key, options })
            return await state.coordinateHandler(key, operation, options)
          }
        `,
      }
    }
    if (url === 'mock:pending-selection') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthPendingMocks')]
          export async function resolveNpmBrowserSelection(options) {
            state.selectionCalls.push(options)
            return state.selectionResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === PLATFORM_URL) {
        return { shortCircuit: true, url: 'mock:pending-platform' }
      }
      if (resolved.url === PROMPT_CLIENT_URL) {
        return { shortCircuit: true, url: 'mock:pending-prompt-client' }
      }
      if (resolved.url === SELECTION_URL) {
        return { shortCircuit: true, url: 'mock:pending-selection' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const {
  NpmLoginExitCodeError,
  npmLoginRequestKey,
  resolveNpmLoginRequestIdentity,
  withPendingNpmLogin,
  withPendingNpmLoginExitCode,
} = await import('../../../../../.vowen/scripts/npm/auth/pending.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMockState() {
  mockState.win32 = false
  mockState.selectionResult = undefined
  mockState.selectionCalls.length = 0
  mockState.coordinateCalls.length = 0
  mockState.coordinateHandler = async (_key, operation) => await operation()
}

test('NpmLoginExitCodeError captures exit code and error name', () => {
  const err = new NpmLoginExitCodeError(42)
  assert.equal(err.exitCode, 42)
  assert.equal(err.name, 'NpmLoginExitCodeError')
  assert.equal(err.message, 'npm login did not complete successfully.')
})

test('resolveNpmLoginRequestIdentity and npmLoginRequestKey build stable keys and reject non-login ops', async () => {
  resetMockState()
  mockState.selectionResult = { browserId: 'chrome-1', account: 'alice' }

  const identity = await resolveNpmLoginRequestIdentity({
    args: ['login', '--auth-type=web'],
    browserId: 'chrome-1',
    cwd: '/tmp/work',
    env: {
      HOME: '/tmp/home',
      NPM_CONFIG_REGISTRY: 'https://registry.npmjs.org/',
      XDG_CONFIG_HOME: '/tmp/xdg',
      npm_config_userconfig: '/tmp/.npmrc',
      pnpm_config_globalconfig: '/tmp/pnpmrc',
    },
    reauthenticate: true,
    tool: 'pnpm',
  })

  assert.equal(identity.intent, 'login')
  assert.equal(identity.account, 'alice')
  assert.deepEqual(mockState.selectionCalls, [{ browserId: 'chrome-1' }])

  const key = npmLoginRequestKey(identity)
  assert.match(key, /"npm-login-v1"/)
  assert.match(key, /"alice"/)

  mockState.selectionResult = undefined
  const ensureIdentity = await resolveNpmLoginRequestIdentity({
    args: ['login'],
    browserId: undefined,
    cwd: undefined,
    env: {},
    intent: 'ensure',
    reauthenticate: false,
    tool: 'npm',
  })
  assert.equal(ensureIdentity.intent, 'ensure')
  assert.equal(ensureIdentity.account, undefined)
  assert.equal(mockState.selectionCalls[1], undefined)

  assert.throws(
    () =>
      npmLoginRequestKey({
        ...identity,
        args: ['publish'],
      }),
    /Only npm login operations can share a pending browser prompt\./,
  )
})

test('withPendingNpmLogin enforces isolated path under VITEST env and delegates on POSIX', async () => {
  resetMockState()
  const identity = await resolveNpmLoginRequestIdentity({
    args: ['login'],
    browserId: undefined,
    cwd: undefined,
    env: {},
    reauthenticate: false,
    tool: 'npm',
  })

  await withEnv({ VITEST: '1', VITEST_WORKER_ID: undefined }, async () => {
    await assert.rejects(
      () => withPendingNpmLogin(identity, async () => 'nope'),
      /npm login coordinator tests must use an isolated socket path\./,
    )
  })

  await withEnv({ VITEST: undefined, VITEST_WORKER_ID: '2' }, async () => {
    await assert.rejects(
      () => withPendingNpmLogin(identity, async () => 'nope'),
      /npm login coordinator tests must use an isolated socket path\./,
    )
  })

  // POSIX path with custom vowenPath + metadataPath under VITEST=1
  await withEnv({ VITEST: '1', VITEST_WORKER_ID: undefined }, async () => {
    const opts = {
      vowenPath: '/tmp/custom/login.sock',
      metadataPath: '/tmp/custom/login.json',
    } as unknown as NpmLoginCoordinatorOptions
    const result = await withPendingNpmLogin(
      identity,
      async () => 'ok-custom',
      opts,
    )
    assert.equal(result, 'ok-custom')
    assert.deepEqual(mockState.coordinateCalls[0]?.options, {
      socketPath: '/tmp/custom/login.sock',
      metadataPath: '/tmp/custom/login.json',
    })
  })

  // POSIX path with default socket/metadata paths (without VITEST)
  resetMockState()
  await withEnv(
    { VITEST: undefined, VITEST_WORKER_ID: undefined },
    async () => {
      const result = await withPendingNpmLogin(
        identity,
        async () => 'ok-default',
      )
      assert.equal(result, 'ok-default')
      const expectedDir = path.join(
        os.tmpdir(),
        `socket-npm-login-${process.getuid?.() ?? process.pid}`,
      )
      assert.deepEqual(mockState.coordinateCalls[0]?.options, {
        socketPath: path.join(expectedDir, 'coordinator.sock'),
        metadataPath: path.join(expectedDir, 'coordinator.json'),
      })
    },
  )
})

test('withPendingNpmLogin coalesces concurrent operations in-process on win32', async () => {
  resetMockState()
  mockState.win32 = true

  const identity = await resolveNpmLoginRequestIdentity({
    args: ['login'],
    browserId: undefined,
    cwd: undefined,
    env: {},
    reauthenticate: false,
    tool: 'npm',
  })

  await withEnv(
    { VITEST: undefined, VITEST_WORKER_ID: undefined },
    async () => {
      let runCount = 0
      let release!: (value: string) => void
      const pendingOp = () => {
        runCount += 1
        return new Promise<string>(resolve => {
          release = resolve
        })
      }

      const first = withPendingNpmLogin(identity, pendingOp)
      const second = withPendingNpmLogin(identity, pendingOp)
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(runCount, 1)

      release('shared-token')
      assert.deepEqual(await Promise.all([first, second]), [
        'shared-token',
        'shared-token',
      ])

      // Subsequent call after settlement runs a fresh operation
      const third = await withPendingNpmLogin(identity, async () => {
        runCount += 1
        return 'fresh-token'
      })
      assert.equal(third, 'fresh-token')
      assert.equal(runCount, 2)
      assert.equal(mockState.coordinateCalls.length, 0)
    },
  )
})

test('withPendingNpmLoginExitCode returns 0, maps non-zero exit codes, and rethrows other errors', async () => {
  resetMockState()
  const identity = await resolveNpmLoginRequestIdentity({
    args: ['login'],
    browserId: undefined,
    cwd: undefined,
    env: {},
    reauthenticate: false,
    tool: 'npm',
  })

  await withEnv(
    { VITEST: undefined, VITEST_WORKER_ID: undefined },
    async () => {
      assert.equal(
        await withPendingNpmLoginExitCode(identity, async () => 0),
        0,
      )
      assert.equal(
        await withPendingNpmLoginExitCode(identity, async () => 7),
        7,
      )
      await assert.rejects(
        () =>
          withPendingNpmLoginExitCode(identity, async () => {
            throw new Error('coordinator down')
          }),
        /coordinator down/,
      )
    },
  )
})
