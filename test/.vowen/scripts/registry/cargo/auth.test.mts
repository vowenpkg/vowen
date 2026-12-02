import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type { BrowseTask } from '../../../../../.vowen/scripts/browser/browse/task.mts'

interface AuthMockState {
  configureResult: boolean
  cratesPageQueue: Array<{
    origin?: string
    tokenPage?: boolean
    challenge?: string
  }>
  handoffQueue: Array<string | undefined>
  inspectImpl: (root: string) => Promise<{
    state: 'authenticated' | 'required'
    crates: readonly string[]
  }>
  isMainModule: boolean
  issueResult: boolean
  logs: Array<{ level: 'error' | 'log'; message: string }>
  runMainCalls: Array<{
    fn: () => Promise<unknown>
    meta: { describe: string; help: string; json?: string }
  }>
  scriptArgs: string[]
  sleepCalls: number[]
  withBrowseTaskCalls: Array<{
    allowedOrigins: readonly string[]
    group: string
    targetUrl: string
  }>
  withBrowseTaskImpl: <T>(
    options: {
      allowedOrigins: readonly string[]
      group: string
      targetUrl: string
    },
    fn: (task: BrowseTask) => Promise<T>,
  ) => Promise<T>
}

const dummyTask: BrowseTask = {
  tabId: 1,
  call: async () => undefined as never,
  close: async () => undefined,
  handoff: async () => ({ outcome: 'continued' }),
  navigate: async () => undefined,
}

const MOCK_KEY = Symbol.for('vowen.test.cargoAuthMocks')
const mockState: AuthMockState = {
  configureResult: true,
  cratesPageQueue: [],
  handoffQueue: [],
  inspectImpl: async () => ({ state: 'required', crates: ['vowen'] }),
  isMainModule: true,
  issueResult: true,
  logs: [],
  runMainCalls: [],
  scriptArgs: [],
  sleepCalls: [],
  withBrowseTaskCalls: [],
  withBrowseTaskImpl: async (_options, fn) => await fn(dummyTask),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cargo-auth-timers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoAuthMocks')]
          export async function sleep(ms) {
            state.sleepCalls.push(ms)
          }
        `,
      }
    }
    if (url === 'mock:cargo-auth-credential') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoAuthMocks')]
          export async function inspectCratesBrowserCredential(root) {
            return await state.inspectImpl(root)
          }
        `,
      }
    }
    if (url === 'mock:cargo-auth-browse') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoAuthMocks')]
          export async function cratesPage() {
            return state.cratesPageQueue.shift() ?? { origin: 'https://crates.io', tokenPage: true, challenge: 'token' }
          }
          export async function handoffForCratesSignIn() {
            return state.handoffQueue.shift()
          }
          export async function issueAndStoreCratesToken() {
            return state.issueResult
          }
          export async function configureTrustedPublisherInPage() {
            return state.configureResult
          }
        `,
      }
    }
    if (url === 'mock:cargo-auth-task') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoAuthMocks')]
          export async function withBrowseTask(options, fn) {
            state.withBrowseTaskCalls.push(options)
            return await state.withBrowseTaskImpl(options, fn)
          }
        `,
      }
    }
    if (url === 'mock:cargo-auth-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoAuthMocks')]
          export function isMainModule() {
            return state.isMainModule
          }
        `,
      }
    }
    if (url === 'mock:cargo-auth-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoAuthMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:cargo-auth-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoAuthMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
          export function getScriptLogger() {
            return {
              log(message) { state.logs.push({ level: 'log', message }) },
              error(message) { state.logs.push({ level: 'error', message }) },
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/registry/cargo/auth.mts')
    ) {
      if (specifier === '../../promises/timers.mts') {
        return { shortCircuit: true, url: 'mock:cargo-auth-timers' }
      }
      if (specifier === './browser/credential.mts') {
        return { shortCircuit: true, url: 'mock:cargo-auth-credential' }
      }
      if (specifier === './browser/browse.mts') {
        return { shortCircuit: true, url: 'mock:cargo-auth-browse' }
      }
      if (specifier === '../../browser/browse/task.mts') {
        return { shortCircuit: true, url: 'mock:cargo-auth-task' }
      }
      if (specifier === '../../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:cargo-auth-is-main' }
      }
      if (specifier === '../../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:cargo-auth-run-main' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:cargo-auth-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  CRATES_IO_AUTH_TIMEOUT_MS,
  CRATES_IO_ENVIRONMENT_NAME,
  CRATES_IO_REPOSITORY_OWNER,
  CRATES_IO_TOKEN_URL,
  CRATES_IO_WORKFLOW_FILENAME,
  bootstrapCratesIoBrowserAuth,
  configureCratesIoTrustedPublisher,
  main,
  repositoryNameForCrate,
} = await import('../../../../../.vowen/scripts/registry/cargo/auth.mts')

test.after(() => {
  hooks.deregister()
})

function resetMocks(): void {
  mockState.configureResult = true
  mockState.cratesPageQueue = []
  mockState.handoffQueue = []
  mockState.inspectImpl = async () => ({ state: 'required', crates: ['vowen'] })
  mockState.issueResult = true
  mockState.logs = []
  mockState.scriptArgs = []
  mockState.sleepCalls = []
  mockState.withBrowseTaskCalls = []
  mockState.withBrowseTaskImpl = async (_options, fn) => await fn(dummyTask)
}

test('entrypoint registers main with runMain when isMainModule is true', async () => {
  assert.equal(mockState.runMainCalls.length, 1)
  assert.equal(
    mockState.runMainCalls[0]?.meta.describe,
    'open the attended crates.io token bootstrap page',
  )
  resetMocks()
  mockState.inspectImpl = async () => ({
    state: 'authenticated',
    crates: ['vowen'],
  })
  const result = await mockState.runMainCalls[0]!.fn()
  assert.deepEqual(result, {
    data: { status: 'authenticated', url: CRATES_IO_TOKEN_URL },
    exitCode: 0,
  })
})

test('repositoryNameForCrate strips helper suffixes', () => {
  assert.equal(repositoryNameForCrate('ajar-hook'), 'ajar')
  assert.equal(repositoryNameForCrate('ajar-core'), 'ajar')
  assert.equal(repositoryNameForCrate('ajar-decmpfs'), 'ajar')
  assert.equal(repositoryNameForCrate('ajar-helper'), 'ajar')
  assert.equal(repositoryNameForCrate('ajar-producer'), 'ajar')
  assert.equal(repositoryNameForCrate('ajar-stub'), 'ajar')
  assert.equal(repositoryNameForCrate('vowen'), 'vowen')
})

test('bootstrapCratesIoBrowserAuth validates timeoutMs and handles all page and handoff outcomes', async t => {
  resetMocks()
  for (const invalidTimeout of [0, -1, 1.5, CRATES_IO_AUTH_TIMEOUT_MS + 1]) {
    await assert.rejects(
      () =>
        bootstrapCratesIoBrowserAuth(dummyTask, ['vowen'], {
          timeoutMs: invalidTimeout,
        }),
      RangeError,
    )
  }

  // Unapproved origin
  mockState.cratesPageQueue = [{ origin: 'https://evil.example' }]
  assert.deepEqual(await bootstrapCratesIoBrowserAuth(dummyTask, ['vowen']), {
    status: 'browser-error',
    message: 'crates.io authentication navigated outside approved origins.',
  })

  // Token page succeeds
  resetMocks()
  mockState.cratesPageQueue = [
    { origin: 'https://crates.io', challenge: 'token', tokenPage: true },
  ]
  mockState.issueResult = true
  assert.deepEqual(await bootstrapCratesIoBrowserAuth(dummyTask, ['vowen']), {
    status: 'authenticated',
    url: CRATES_IO_TOKEN_URL,
  })

  // Token page fails to confirm storage
  resetMocks()
  mockState.cratesPageQueue = [
    { origin: 'https://crates.io', challenge: 'token', tokenPage: true },
  ]
  mockState.issueResult = false
  assert.deepEqual(await bootstrapCratesIoBrowserAuth(dummyTask, ['vowen']), {
    status: 'browser-error',
    message:
      'crates.io token bootstrap did not confirm secure credential storage.',
  })

  // Human challenge handoff timeout
  resetMocks()
  mockState.cratesPageQueue = [
    { origin: 'https://github.com', challenge: 'human' },
  ]
  mockState.handoffQueue = ['timeout']
  assert.deepEqual(await bootstrapCratesIoBrowserAuth(dummyTask, ['vowen']), {
    status: 'timeout',
    message: 'crates.io token setup timed out. Retry the browser bootstrap.',
  })

  // Unknown challenge handoff closed / cancelled
  for (const outcome of ['closed', 'cancelled']) {
    resetMocks()
    mockState.cratesPageQueue = [
      { origin: 'https://crates.io', challenge: 'unknown', tokenPage: false },
    ]
    mockState.handoffQueue = [outcome]
    assert.deepEqual(await bootstrapCratesIoBrowserAuth(dummyTask, ['vowen']), {
      status: 'closed',
      message:
        'crates.io token setup was cancelled. Retry the browser bootstrap.',
    })
  }

  // Handoff continues -> sleeps -> loops to token page
  resetMocks()
  mockState.cratesPageQueue = [
    { origin: 'https://github.com', challenge: 'human' },
    { origin: 'https://crates.io', challenge: 'token', tokenPage: true },
  ]
  mockState.handoffQueue = ['continued']
  mockState.issueResult = true
  assert.deepEqual(
    await bootstrapCratesIoBrowserAuth(dummyTask, ['vowen'], {
      timeoutMs: 5000,
    }),
    { status: 'authenticated', url: CRATES_IO_TOKEN_URL },
  )
  assert.equal(mockState.sleepCalls.length, 1)

  // Deadline already elapsed before loop enters
  resetMocks()
  let clock = 1000
  const nowMock = t.mock.method(Date, 'now', () => {
    const current = clock
    clock += 1000
    return current
  })
  try {
    assert.deepEqual(
      await bootstrapCratesIoBrowserAuth(dummyTask, ['vowen'], {
        timeoutMs: 100,
      }),
      {
        status: 'timeout',
        message:
          'crates.io authentication timed out before token setup completed.',
      },
    )
  } finally {
    nowMock.mock.restore()
  }
})

test('configureCratesIoTrustedPublisher maps success and failure', async () => {
  resetMocks()
  mockState.configureResult = true
  assert.deepEqual(
    await configureCratesIoTrustedPublisher(dummyTask, 'ajar-hook'),
    { status: 'configured', crate: 'ajar-hook' },
  )

  mockState.configureResult = false
  assert.deepEqual(
    await configureCratesIoTrustedPublisher(dummyTask, 'ajar-hook', {
      environmentName: 'custom-env',
      repositoryName: 'custom-repo',
      workflowFilename: 'custom.yml',
    }),
    {
      status: 'browser-error',
      message: 'crates.io did not confirm the trusted-publisher configuration.',
    },
  )
})

test('main handles --configure-publisher success, failure, and thrown error', async () => {
  resetMocks()
  mockState.configureResult = true
  const ok = await main(['--configure-publisher', 'ajar-hook'])
  assert.deepEqual(ok, {
    data: { status: 'configured', crate: 'ajar-hook' },
    exitCode: 0,
  })
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'log')
  assert.match(
    mockState.logs[0]?.message ?? '',
    new RegExp(
      `${CRATES_IO_REPOSITORY_OWNER}.*${CRATES_IO_WORKFLOW_FILENAME}.*${CRATES_IO_ENVIRONMENT_NAME}`,
    ),
  )

  resetMocks()
  mockState.configureResult = false
  const fail = await main([
    '--configure-publisher',
    'ajar-hook',
    '--repo',
    'custom',
    '--environment',
    'staging',
    '--workflow',
    'ci.yml',
  ])
  assert.equal(fail.exitCode, 1)
  assert.equal(mockState.logs[0]?.level, 'error')

  resetMocks()
  mockState.withBrowseTaskImpl = async () => {
    throw new Error('browser unavailable')
  }
  const thrown = await main(['--configure-publisher', 'ajar-hook'])
  assert.deepEqual(thrown, {
    data: {
      message: 'crates.io trusted-publisher configuration failed.',
      status: 'browser-error',
    },
    exitCode: 1,
  })
  assert.equal(mockState.logs[0]?.level, 'error')
})

test('main handles bootstrap auth when already authenticated, via browser, on failure, and on throw', async () => {
  resetMocks()
  mockState.inspectImpl = async () => ({
    state: 'authenticated',
    crates: ['vowen'],
  })
  const alreadyAuth = await main([])
  assert.deepEqual(alreadyAuth, {
    data: { status: 'authenticated', url: CRATES_IO_TOKEN_URL },
    exitCode: 0,
  })
  assert.equal(mockState.withBrowseTaskCalls.length, 0)
  assert.equal(mockState.logs[0]?.level, 'log')

  resetMocks()
  mockState.inspectImpl = async () => ({
    state: 'required',
    crates: ['vowen'],
  })
  mockState.cratesPageQueue = [
    { origin: 'https://crates.io', challenge: 'token', tokenPage: true },
  ]
  mockState.issueResult = true
  const viaBrowser = await main([])
  assert.deepEqual(viaBrowser, {
    data: { status: 'authenticated', url: CRATES_IO_TOKEN_URL },
    exitCode: 0,
  })
  assert.equal(mockState.withBrowseTaskCalls.length, 1)

  resetMocks()
  mockState.inspectImpl = async () => ({
    state: 'required',
    crates: ['vowen'],
  })
  mockState.cratesPageQueue = [
    { origin: 'https://crates.io', challenge: 'human' },
  ]
  mockState.handoffQueue = ['closed']
  const cancelled = await main([])
  assert.equal(cancelled.exitCode, 1)
  assert.equal(mockState.logs[0]?.level, 'error')

  resetMocks()
  mockState.inspectImpl = async () => {
    throw new Error('inspection failed')
  }
  const threw = await main([])
  assert.deepEqual(threw, {
    data: {
      message: 'crates.io browser bootstrap failed.',
      status: 'browser-error',
    },
    exitCode: 1,
  })
  assert.equal(mockState.logs[0]?.level, 'error')
})
