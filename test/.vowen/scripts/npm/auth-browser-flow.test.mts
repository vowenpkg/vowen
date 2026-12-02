import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { BrowseTask } from '../../../../.vowen/scripts/browser/browse/task.mts'

const MOCK_KEY = Symbol.for('vowen.test.npmAuthBrowserFlowMocks')

interface BrowserFlowMockState {
  openBrowseTaskCalls: unknown[]
  openBrowseTaskResult: BrowseTask | undefined
  rememberCalls: unknown[]
  rememberResult: boolean
  browseHandoffContinuedResult: boolean
  verifyIdentityCalls: Array<{ task: BrowseTask; account: string }>
  verifyIdentityError: Error | undefined
  npmWhoamiResult: string | undefined
  nativeGrantUrlResult: URL | undefined
  openNativeGrantCalls: Array<{ url: string; options: unknown }>
  openNativeGrantResult: BrowseTask | undefined
  openNativeGrantError: Error | undefined
}

const mockState: BrowserFlowMockState = {
  openBrowseTaskCalls: [],
  openBrowseTaskResult: undefined,
  rememberCalls: [],
  rememberResult: true,
  browseHandoffContinuedResult: true,
  verifyIdentityCalls: [],
  verifyIdentityError: undefined,
  npmWhoamiResult: 'alice',
  nativeGrantUrlResult: new URL('https://www.npmjs.com/auth/cli/token-1'),
  openNativeGrantCalls: [],
  openNativeGrantResult: undefined,
  openNativeGrantError: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const resolveUrl = (relativePath: string) =>
  pathToFileURL(fileURLToPath(new URL(relativePath, import.meta.url))).href

const TARGET_URL = resolveUrl(
  '../../../../.vowen/scripts/npm/auth-browser-flow.mts',
)
const TASK_URL = resolveUrl(
  '../../../../.vowen/scripts/browser/browse/task.mts',
)
const SELECTION_URL = resolveUrl(
  '../../../../.vowen/scripts/npm/browser/selection.mts',
)
const BROWSE_IDENTITY_URL = resolveUrl(
  '../../../../.vowen/scripts/registry/npm/npm-browse-identity.mts',
)
const AUTH_IDENTITY_URL = resolveUrl(
  '../../../../.vowen/scripts/registry/npm/auth-identity.mts',
)
const NATIVE_LOGIN_URL = resolveUrl(
  '../../../../.vowen/scripts/registry/npm/native-login.mts',
)

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:abf-task') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthBrowserFlowMocks')]
          export async function openBrowseTask(config) {
            state.openBrowseTaskCalls.push(config)
            return state.openBrowseTaskResult
          }
        `,
      }
    }
    if (url === 'mock:abf-selection') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthBrowserFlowMocks')]
          export async function rememberVerifiedNpmBrowserSelection(config) {
            state.rememberCalls.push(config)
            return state.rememberResult
          }
        `,
      }
    }
    if (url === 'mock:abf-browse-identity') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthBrowserFlowMocks')]
          export function browseHandoffContinued() {
            return state.browseHandoffContinuedResult
          }
          export async function verifyNpmBrowseIdentity(task, account) {
            state.verifyIdentityCalls.push({ task, account })
            if (state.verifyIdentityError) {
              throw state.verifyIdentityError
            }
          }
        `,
      }
    }
    if (url === 'mock:abf-auth-identity') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthBrowserFlowMocks')]
          export async function npmWhoami() {
            return state.npmWhoamiResult
          }
        `,
      }
    }
    if (url === 'mock:abf-native-login') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthBrowserFlowMocks')]
          export function nativeNpmGrantUrl() {
            return state.nativeGrantUrlResult
          }
          export async function openNativeNpmGrantUrl(url, options) {
            state.openNativeGrantCalls.push({ url, options })
            if (state.openNativeGrantError) {
              throw state.openNativeGrantError
            }
            return state.openNativeGrantResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === TASK_URL) {
        return { shortCircuit: true, url: 'mock:abf-task' }
      }
      if (resolved.url === SELECTION_URL) {
        return { shortCircuit: true, url: 'mock:abf-selection' }
      }
      if (resolved.url === BROWSE_IDENTITY_URL) {
        return { shortCircuit: true, url: 'mock:abf-browse-identity' }
      }
      if (resolved.url === AUTH_IDENTITY_URL) {
        return { shortCircuit: true, url: 'mock:abf-auth-identity' }
      }
      if (resolved.url === NATIVE_LOGIN_URL) {
        return { shortCircuit: true, url: 'mock:abf-native-login' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const {
  createNpmAuthBrowserFlow,
  finishNpmAuthBrowser,
  openNpmAuthBrowser,
  redactNpmAuthOutput,
  verifyExplicitNpmBrowserSelection,
} = await import('../../../../.vowen/scripts/npm/auth-browser-flow.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMockState() {
  mockState.openBrowseTaskCalls.length = 0
  mockState.openBrowseTaskResult = undefined
  mockState.rememberCalls.length = 0
  mockState.rememberResult = true
  mockState.browseHandoffContinuedResult = true
  mockState.verifyIdentityCalls.length = 0
  mockState.verifyIdentityError = undefined
  mockState.npmWhoamiResult = 'alice'
  mockState.nativeGrantUrlResult = new URL(
    'https://www.npmjs.com/auth/cli/token-1',
  )
  mockState.openNativeGrantCalls.length = 0
  mockState.openNativeGrantResult = undefined
  mockState.openNativeGrantError = undefined
}

function makeFakeTask(overrides?: {
  closeError?: Error | undefined
  handoffResult?: unknown
}): BrowseTask & { closedCount: number; handoffMessages: string[] } {
  const task = {
    closedCount: 0,
    handoffMessages: [] as string[],
    call: async <T,>() => ({}) as T,
    close: async () => {
      task.closedCount += 1
      if (overrides?.closeError) {
        throw overrides.closeError
      }
    },
    handoff: async (message: string) => {
      task.handoffMessages.push(message)
      return (overrides?.handoffResult ?? { status: 'continued' }) as Awaited<
        ReturnType<BrowseTask['handoff']>
      >
    },
  }
  return task as unknown as BrowseTask & {
    closedCount: number
    handoffMessages: string[]
  }
}

test('createNpmAuthBrowserFlow initializes defaults and optional callback', () => {
  const onFailure = () => {}
  const plain = createNpmAuthBrowserFlow(onFailure)
  assert.equal(plain.finished, false)
  assert.equal(plain.succeeded, false)
  assert.equal(plain.onCleanupFailure, onFailure)
  assert.equal(Object.hasOwn(plain, 'onBrowserTaskFinished'), false)

  const onFinished = () => {}
  const withHook = createNpmAuthBrowserFlow(onFailure, {
    onBrowserTaskFinished: onFinished,
  })
  assert.equal(withHook.onBrowserTaskFinished, onFinished)
})

test('finishNpmAuthBrowser handles idempotency, task closing, cleanup failure, and deferred browserWork', async () => {
  let cleanupFailures = 0
  const finishedAccounts: Array<string | undefined> = []
  const flow = createNpmAuthBrowserFlow(
    () => {
      cleanupFailures += 1
    },
    {
      onBrowserTaskFinished: account => {
        finishedAccounts.push(account)
      },
    },
  )

  let waitCancelled = false
  flow.cancelWait = () => {
    waitCancelled = true
  }
  flow.child = { kill: () => true }

  // Already finished without finalizing returns resolved promise
  const preFinished = createNpmAuthBrowserFlow(() => {})
  preFinished.finished = true
  await finishNpmAuthBrowser(preFinished, 1)

  // No task attached
  await finishNpmAuthBrowser(flow, 0)
  assert.equal(flow.finished, true)
  assert.equal(flow.succeeded, true)
  assert.equal(flow.child, undefined)
  assert.equal(waitCancelled, true)
  assert.equal(flow.cancelWait, undefined)
  assert.deepEqual(finishedAccounts, [])

  // Second call returns existing finalizing promise
  await finishNpmAuthBrowser(flow, 1)
  assert.equal(flow.succeeded, true)

  // With task that closes cleanly
  const taskOk = makeFakeTask()
  const flowOk = createNpmAuthBrowserFlow(
    () => {
      cleanupFailures += 1
    },
    {
      onBrowserTaskFinished: account => {
        finishedAccounts.push(account)
      },
    },
  )
  flowOk.task = taskOk
  flowOk.observedAccount = 'alice'
  await finishNpmAuthBrowser(flowOk, 0)
  assert.equal(taskOk.closedCount, 1)
  assert.equal(flowOk.task, undefined)
  assert.deepEqual(finishedAccounts, ['alice'])
  assert.equal(cleanupFailures, 0)

  // With task whose close() rejects
  const taskFail = makeFakeTask({ closeError: new Error('close boom') })
  const flowFail = createNpmAuthBrowserFlow(
    () => {
      cleanupFailures += 1
    },
    {
      onBrowserTaskFinished: account => {
        finishedAccounts.push(account)
      },
    },
  )
  flowFail.task = taskFail
  await finishNpmAuthBrowser(flowFail, 1)
  assert.equal(flowFail.succeeded, false)
  assert.equal(cleanupFailures, 1)
  assert.deepEqual(finishedAccounts, ['alice'])

  // Deferred while browserWork is still running (both resolve and reject paths)
  let resolveWork!: () => void
  const taskDeferred = makeFakeTask()
  const flowDeferred = createNpmAuthBrowserFlow(() => {}, {
    onBrowserTaskFinished: account => {
      finishedAccounts.push(account)
    },
  })
  flowDeferred.task = taskDeferred
  flowDeferred.observedAccount = 'bob'
  flowDeferred.browserWork = new Promise<void>(resolve => {
    resolveWork = resolve
  })
  flowDeferred.browserWorkFinished = false

  await finishNpmAuthBrowser(flowDeferred, 0)
  assert.equal(taskDeferred.closedCount, 0)
  resolveWork()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(taskDeferred.closedCount, 1)
  assert.deepEqual(finishedAccounts, ['alice', 'bob'])

  let rejectWork!: (error: Error) => void
  const taskDeferredErr = makeFakeTask()
  const flowDeferredErr = createNpmAuthBrowserFlow(() => {})
  flowDeferredErr.task = taskDeferredErr
  flowDeferredErr.browserWork = new Promise<void>((_resolve, reject) => {
    rejectWork = reject
  })
  flowDeferredErr.browserWorkFinished = false
  await finishNpmAuthBrowser(flowDeferredErr, 0)
  rejectWork(new Error('work failed'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(taskDeferredErr.closedCount, 1)
})

test('openNpmAuthBrowser opens grant task on success and handles missing account, invalid URL, and errors', async () => {
  resetMockState()
  const warnings: string[] = []
  const logger = {
    log: () => {},
    warn: (message: string) => {
      warnings.push(message)
    },
  }
  const formatError = (error: unknown) =>
    error instanceof Error ? error.message : String(error)

  // Happy path with browserId
  const task = makeFakeTask()
  mockState.openNativeGrantResult = task
  const flow1 = createNpmAuthBrowserFlow(() => {})
  let started = 0
  await openNpmAuthBrowser({
    browserId: 'chrome-1',
    flow: flow1,
    formatError,
    logger,
    onBrowserTaskStarted: () => {
      started += 1
    },
    taskName: 'npm publish',
    url: 'https://www.npmjs.com/auth/cli/token-1',
  })
  assert.equal(flow1.task, task)
  assert.equal(flow1.observedAccount, 'alice')
  assert.equal(started, 1)
  assert.deepEqual(mockState.openNativeGrantCalls, [
    {
      url: 'https://www.npmjs.com/auth/cli/token-1',
      options: { browserId: 'chrome-1', taskName: 'npm publish' },
    },
  ])
  assert.deepEqual(warnings, [])

  // Happy path without browserId or onBrowserTaskStarted
  resetMockState()
  mockState.openNativeGrantResult = task
  const flowNoBrowser = createNpmAuthBrowserFlow(() => {})
  await openNpmAuthBrowser({
    flow: flowNoBrowser,
    formatError,
    logger,
    taskName: 'npm login',
    url: 'https://www.npmjs.com/auth/cli/token-1',
  })
  assert.deepEqual(mockState.openNativeGrantCalls, [
    {
      url: 'https://www.npmjs.com/auth/cli/token-1',
      options: { taskName: 'npm login' },
    },
  ])

  // Missing npm CLI account stops child and warns
  resetMockState()
  mockState.npmWhoamiResult = undefined
  let killed = 0
  const flowNoAccount = createNpmAuthBrowserFlow(() => {})
  flowNoAccount.child = {
    kill: () => {
      killed += 1
      return true
    },
  }
  await openNpmAuthBrowser({
    flow: flowNoAccount,
    formatError,
    logger,
    taskName: 'npm login',
    url: 'https://www.npmjs.com/auth/cli/token-1',
  })
  assert.equal(killed, 1)
  assert.equal(flowNoAccount.observedAccount, undefined)
  assert.match(warnings.at(-1) ?? '', /could not be verified/)

  // Invalid grant URL stops child and warns
  resetMockState()
  mockState.nativeGrantUrlResult = undefined
  const flowBadUrl = createNpmAuthBrowserFlow(() => {})
  await openNpmAuthBrowser({
    flow: flowBadUrl,
    formatError,
    logger,
    taskName: 'npm login',
    url: 'https://evil.example/auth',
  })
  assert.match(warnings.at(-1) ?? '', /invalid browser approval URL/)

  // Error after flow.task is already assigned warns about open browser task without killing child
  resetMockState()
  mockState.openNativeGrantResult = task
  const flowPostTaskErr = createNpmAuthBrowserFlow(() => {})
  let postKilled = 0
  flowPostTaskErr.child = {
    kill: () => {
      postKilled += 1
      return true
    },
  }
  await openNpmAuthBrowser({
    flow: flowPostTaskErr,
    formatError,
    logger,
    onBrowserTaskStarted: () => {
      throw new Error('started callback failed')
    },
    taskName: 'npm login',
    url: 'https://www.npmjs.com/auth/cli/token-1',
  })
  assert.equal(postKilled, 0)
  assert.equal(flowPostTaskErr.observedAccount, undefined)
  assert.match(
    warnings.at(-1) ?? '',
    /npm browser approval failed: started callback failed/,
  )

  // Error ignored when flow.succeeded is already true
  resetMockState()
  mockState.openNativeGrantError = new Error('late failure')
  const warningCountBefore = warnings.length
  const flowSucceeded = createNpmAuthBrowserFlow(() => {})
  flowSucceeded.succeeded = true
  await openNpmAuthBrowser({
    flow: flowSucceeded,
    formatError,
    logger,
    taskName: 'npm login',
    url: 'https://www.npmjs.com/auth/cli/token-1',
  })
  assert.equal(warnings.length, warningCountBefore)
})

test('verifyExplicitNpmBrowserSelection verifies identity, closes task, and saves selection', async () => {
  resetMockState()
  const task = makeFakeTask()
  mockState.openBrowseTaskResult = task

  await verifyExplicitNpmBrowserSelection('chrome-1', 'alice', {
    selectionPath: '/tmp/selection.json',
  })
  assert.equal(task.closedCount, 1)
  assert.equal(mockState.verifyIdentityCalls.length, 1)
  assert.deepEqual(mockState.rememberCalls, [
    {
      account: 'alice',
      browserAccount: 'alice',
      browserId: 'chrome-1',
      browserTaskFinished: true,
      browserTaskStarted: true,
      path: '/tmp/selection.json',
      verified: true,
    },
  ])

  // Without selectionPath
  resetMockState()
  const task2 = makeFakeTask()
  mockState.openBrowseTaskResult = task2
  await verifyExplicitNpmBrowserSelection('chrome-2', 'bob')
  assert.equal(task2.closedCount, 1)
  assert.equal(Object.hasOwn(mockState.rememberCalls[0]!, 'path'), false)

  // Handoff did not continue -> throws and closes task
  resetMockState()
  const task3 = makeFakeTask()
  mockState.openBrowseTaskResult = task3
  mockState.browseHandoffContinuedResult = false
  await assert.rejects(
    () => verifyExplicitNpmBrowserSelection('chrome-3', 'alice'),
    /The npm browser selection handoff did not continue\./,
  )
  assert.equal(task3.closedCount, 1)

  // Save failure -> throws
  resetMockState()
  const task4 = makeFakeTask()
  mockState.openBrowseTaskResult = task4
  mockState.rememberResult = false
  await assert.rejects(
    () => verifyExplicitNpmBrowserSelection('chrome-4', 'alice'),
    /The verified npm browser selection could not be saved\./,
  )
  assert.equal(task4.closedCount, 1)
})

test('redactNpmAuthOutput redacts npm auth, login, and done URLs while preserving other text', () => {
  const input = [
    'Open https://www.npmjs.com/auth/cli/abc-123 to continue.',
    'Or https://npmjs.com/login?next=%2Flogin%2Fcli%2Fxyz_9',
    'Done: http://registry.npmjs.org/-/v1/done?authId=secret-token',
    'Docs: https://docs.npmjs.com/cli/v10',
  ].join('\n')

  const redacted = redactNpmAuthOutput(input)
  assert.equal(
    redacted,
    [
      'Open [redacted npm authentication grant] to continue.',
      'Or [redacted npm authentication grant]',
      'Done: [redacted npm authentication grant]',
      'Docs: https://docs.npmjs.com/cli/v10',
    ].join('\n'),
  )
})
