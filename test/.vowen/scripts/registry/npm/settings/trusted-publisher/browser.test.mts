import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as BrowserModule from '../../../../../../../.vowen/scripts/registry/npm/settings/trusted-publisher/browser.mts'

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'substep' | 'success' | 'warn'
  message: string
}

interface MockTask {
  callCalls: Array<{ args: Record<string, unknown>; tool: string }>
  callImpl?:
    | ((
        tool: string,
        args: Record<string, unknown>,
      ) => Promise<Record<string, unknown>>)
    | undefined
  handoffCalls: Array<{ reason: string; timeoutMs: number | undefined }>
  handoffImpl?:
    | ((reason: string, timeoutMs?: number) => Promise<unknown>)
    | undefined
}

interface MockState {
  logs: LogEntry[]
  permissionsCliCalls: Array<{ args: unknown; packages: readonly string[] }>
  permissionsCliImpl?:
    | ((config: {
        args: unknown
        packages: readonly string[]
      }) => Promise<{ exitCode: number; data?: unknown }>)
    | undefined
  publisherNapiCalls: string[]
  publisherNapiImpl?:
    | ((repository: string) => Promise<readonly string[]>)
    | undefined
  task: MockTask
  verifyIdentityCalls: Array<{ account: string; task: unknown }>
  verifyIdentityImpl?:
    | ((task: unknown, account: string) => Promise<void>)
    | undefined
  whoamiImpl?: (() => Promise<string | undefined>) | undefined
  withBrowseTaskCalls: Array<Record<string, unknown>>
  withBrowseTaskImpl?:
    | ((
        options: Record<string, unknown>,
        run: (task: unknown) => Promise<unknown>,
      ) => Promise<unknown>)
    | undefined
  worklistImpl?: (() => Promise<string[]>) | undefined
}

const MOCK_KEY = Symbol.for(
  'vowen.registry.trusted-publisher-browser.test.mocks',
)
const mockState: MockState = {
  logs: [],
  permissionsCliCalls: [],
  publisherNapiCalls: [],
  task: {
    callCalls: [],
    handoffCalls: [],
  },
  verifyIdentityCalls: [],
  withBrowseTaskCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const BROWSER_PATH = path.resolve(
  process.cwd(),
  '.vowen/scripts/registry/npm/settings/trusted-publisher/browser.mts',
)
const BROWSER_URL = pathToFileURL(BROWSER_PATH).href
const ARGUMENTS_URL = pathToFileURL(
  path.resolve(
    process.cwd(),
    '.vowen/scripts/registry/npm/settings/trusted-publisher/arguments.mts',
  ),
).href

const MOCK_BROWSE_TASK_URL = 'mock:tp-browser-browse-task?test=1'
const MOCK_AUTH_IDENTITY_URL = 'mock:tp-browser-auth-identity?test=1'
const MOCK_BROWSE_IDENTITY_URL = 'mock:tp-browser-browse-identity?test=1'
const MOCK_PUBLISHER_SOURCE_URL = 'mock:tp-browser-publisher-source?test=1'
const MOCK_WORKLIST_URL = 'mock:tp-browser-worklist?test=1'
const MOCK_PERMISSIONS_CLI_URL = 'mock:tp-browser-permissions-cli?test=1'
const MOCK_SHARED_URL = 'mock:tp-browser-shared?test=1'

const MOCK_BROWSE_TASK_SOURCE = `
const state = globalThis[Symbol.for('vowen.registry.trusted-publisher-browser.test.mocks')]
export async function withBrowseTask(options, run) {
  state.withBrowseTaskCalls.push(options)
  if (state.withBrowseTaskImpl) {
    return await state.withBrowseTaskImpl(options, run)
  }
  const task = {
    tabId: 1,
    async call(tool, args = {}) {
      state.task.callCalls.push({ tool, args })
      if (state.task.callImpl) {
        return await state.task.callImpl(tool, args)
      }
      return { state: 'unconfigured' }
    },
    async handoff(reason, timeoutMs) {
      state.task.handoffCalls.push({ reason, timeoutMs })
      if (state.task.handoffImpl) {
        return await state.task.handoffImpl(reason, timeoutMs)
      }
      return { outcome: 'continued' }
    },
    async close() {},
    async navigate() { return {} },
  }
  return await run(task)
}
`

const MOCK_AUTH_IDENTITY_SOURCE = `
const state = globalThis[Symbol.for('vowen.registry.trusted-publisher-browser.test.mocks')]
export async function npmWhoami() {
  if (state.whoamiImpl) {
    return await state.whoamiImpl()
  }
  return 'socket-bot'
}
`

const MOCK_BROWSE_IDENTITY_SOURCE = `
const state = globalThis[Symbol.for('vowen.registry.trusted-publisher-browser.test.mocks')]
export async function verifyNpmBrowseIdentity(task, account) {
  state.verifyIdentityCalls.push({ task, account })
  if (state.verifyIdentityImpl) {
    return await state.verifyIdentityImpl(task, account)
  }
}
`

const MOCK_PUBLISHER_SOURCE_SOURCE = `
const state = globalThis[Symbol.for('vowen.registry.trusted-publisher-browser.test.mocks')]
export async function readPublisherNapiPlatforms(repository) {
  state.publisherNapiCalls.push(repository)
  if (state.publisherNapiImpl) {
    return await state.publisherNapiImpl(repository)
  }
  return []
}
`

const MOCK_WORKLIST_SOURCE = `
const state = globalThis[Symbol.for('vowen.registry.trusted-publisher-browser.test.mocks')]
export async function readVowenRegistryWorklist() {
  if (state.worklistImpl) {
    return await state.worklistImpl()
  }
  return ['@vowen-registry/pkg-a', '@vowen-registry/pkg-b']
}
`

const MOCK_PERMISSIONS_CLI_SOURCE = `
const state = globalThis[Symbol.for('vowen.registry.trusted-publisher-browser.test.mocks')]
export async function runTrustedPublisherPermissionMode(config) {
  state.permissionsCliCalls.push(config)
  if (state.permissionsCliImpl) {
    return await state.permissionsCliImpl(config)
  }
  return { exitCode: 0, data: { ok: true } }
}
`

const MOCK_SHARED_SOURCE = `
const state = globalThis[Symbol.for('vowen.registry.trusted-publisher-browser.test.mocks')]
export const logger = {
  error(message) { state.logs.push({ level: 'error', message: String(message) }) },
  fail(message) { state.logs.push({ level: 'fail', message: String(message) }) },
  info(message) { state.logs.push({ level: 'info', message: String(message) }) },
  log(message) { state.logs.push({ level: 'log', message: String(message) }) },
  substep(message) { state.logs.push({ level: 'substep', message: String(message) }) },
  success(message) { state.logs.push({ level: 'success', message: String(message) }) },
  warn(message) { state.logs.push({ level: 'warn', message: String(message) }) },
}
`

registerHooks({
  load(url, context, nextLoad) {
    if (url === MOCK_BROWSE_TASK_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_BROWSE_TASK_SOURCE,
      }
    }
    if (url === MOCK_AUTH_IDENTITY_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_AUTH_IDENTITY_SOURCE,
      }
    }
    if (url === MOCK_BROWSE_IDENTITY_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_BROWSE_IDENTITY_SOURCE,
      }
    }
    if (url === MOCK_PUBLISHER_SOURCE_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_PUBLISHER_SOURCE_SOURCE,
      }
    }
    if (url === MOCK_WORKLIST_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_WORKLIST_SOURCE,
      }
    }
    if (url === MOCK_PERMISSIONS_CLI_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_PERMISSIONS_CLI_SOURCE,
      }
    }
    if (url === MOCK_SHARED_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_SHARED_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === BROWSER_URL) {
      if (specifier === '../../../../browser/browse/task.mts') {
        return { shortCircuit: true, url: MOCK_BROWSE_TASK_URL }
      }
      if (specifier === '../../auth-identity.mts') {
        return { shortCircuit: true, url: MOCK_AUTH_IDENTITY_URL }
      }
      if (specifier === '../../npm-browse-identity.mts') {
        return { shortCircuit: true, url: MOCK_BROWSE_IDENTITY_URL }
      }
      if (specifier === '../publisher-source.mts') {
        return { shortCircuit: true, url: MOCK_PUBLISHER_SOURCE_URL }
      }
      if (specifier === './worklist.mts') {
        return { shortCircuit: true, url: MOCK_WORKLIST_URL }
      }
      if (specifier === './permissions-cli.mts') {
        return { shortCircuit: true, url: MOCK_PERMISSIONS_CLI_URL }
      }
    }
    if (
      (context.parentURL === BROWSER_URL ||
        context.parentURL === ARGUMENTS_URL) &&
      specifier === '../../../shared.mts'
    ) {
      return { shortCircuit: true, url: MOCK_SHARED_URL }
    }
    return nextResolve(specifier, context)
  },
})

const browser = (await import(BROWSER_URL)) as typeof BrowserModule

function resetMocks(t: test.TestContext): void {
  const originalArgv = [...process.argv]
  const originalExitCode = process.exitCode
  const reset = () => {
    process.argv = [...originalArgv]
    process.exitCode = originalExitCode
    mockState.logs = []
    mockState.permissionsCliCalls = []
    mockState.permissionsCliImpl = undefined
    mockState.publisherNapiCalls = []
    mockState.publisherNapiImpl = undefined
    mockState.task = {
      callCalls: [],
      handoffCalls: [],
    }
    mockState.verifyIdentityCalls = []
    mockState.verifyIdentityImpl = undefined
    mockState.whoamiImpl = undefined
    mockState.withBrowseTaskCalls = []
    mockState.withBrowseTaskImpl = undefined
    mockState.worklistImpl = undefined
  }
  reset()
  t.after(reset)
}

function makeBinding(
  overrides: {
    allowManageDistTags?: boolean
    allowNpmPublish?: boolean
    environmentName?: string
    id?: string | undefined
    permissions?: string[]
    provider?: string
    repositoryName?: string
    repositoryOwner?: string
    workflowFilename?: string
  } = {},
): Record<string, unknown> {
  const allowManageDistTags = overrides.allowManageDistTags ?? true
  const allowNpmPublish = overrides.allowNpmPublish ?? false
  const hasId = !Object.hasOwn(overrides, 'id') || overrides.id !== undefined
  const id = Object.hasOwn(overrides, 'id') ? overrides.id : 'id-default'
  const permissions = overrides.permissions ?? [
    'createStagedPackage',
    ...(allowNpmPublish ? ['createPackage'] : []),
    ...(allowManageDistTags ? ['manageDistTags'] : []),
  ]
  return {
    allowManageDistTags,
    allowNpmPublish,
    environmentName: overrides.environmentName ?? 'publish-npm',
    ...(hasId
      ? {
          id,
          permissions,
          provider: overrides.provider ?? 'github',
        }
      : {}),
    repositoryName: overrides.repositoryName ?? 'demo-repo',
    repositoryOwner: overrides.repositoryOwner ?? 'example-org',
    workflowFilename: overrides.workflowFilename ?? 'publish-npm.yml',
  }
}

test('helper exports format URLs and OTP wake phrases', () => {
  assert.equal(
    browser.accessUrl('@scope/pkg name'),
    'https://www.npmjs.com/package/%40scope%2Fpkg%20name/access',
  )
  assert.equal(
    browser.npmOtpWakePhrase('@scope/pkg'),
    'resume npm OTP for @scope/pkg',
  )
  assert.equal(browser.NPM_OTP_WAIT_MS, 24 * 60 * 60 * 1000)
})

test('applyOne returns failed when npm CLI identity is unavailable', async t => {
  resetMocks(t)
  mockState.whoamiImpl = async () => undefined

  const res = await browser.applyOne('pkg-a', { drive: false })
  assert.equal(res.status, 'failed')
  assert.match(res.detail ?? '', /npm CLI identity is unavailable/)
})

test('applyOne handles challenge handoff success, failure, and persistent challenge', async t => {
  resetMocks(t)
  let evalCount = 0
  mockState.task.callImpl = async () => {
    evalCount += 1
    if (evalCount === 1) {
      return { state: 'challenge' }
    }
    return { current: makeBinding(), state: 'configured' }
  }

  const ok = await browser.applyOne('pkg-a', { drive: false })
  assert.equal(ok.status, 'conforms')
  assert.equal(mockState.task.handoffCalls.length, 1)
  assert.equal(
    mockState.task.handoffCalls[0]!.timeoutMs,
    browser.NPM_OTP_WAIT_MS,
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'info' && l.message.includes('resume npm OTP for pkg-a'),
    ),
  )

  mockState.task.callCalls = []
  mockState.task.handoffCalls = []
  mockState.task.callImpl = async () => ({ state: 'challenge' })
  mockState.task.handoffImpl = async () => ({ outcome: 'timed-out' })
  const timedOut = await browser.applyOne('pkg-a', { drive: false })
  assert.equal(timedOut.status, 'failed')
  assert.match(
    timedOut.detail ?? '',
    /npm trusted-publisher challenge timed-out/,
  )

  mockState.task.handoffImpl = async () => ({ outcome: 'continued' })
  const persistent = await browser.applyOne('pkg-a', { drive: false })
  assert.equal(persistent.status, 'failed')
  assert.match(
    persistent.detail ?? '',
    /npm challenge remained after human handoff/,
  )
})

test('applyOne skips unconfigured package without repo override and fails on multiple-repo bindings without override', async t => {
  resetMocks(t)
  mockState.task.callImpl = async () => ({ state: 'unconfigured' })

  const skipped = await browser.applyOne('pkg-a', { drive: false })
  assert.equal(skipped.status, 'skipped')
  assert.match(skipped.detail ?? '', /unconfigured and no repo derivable/)

  mockState.task.callImpl = async () => ({
    bindings: [
      makeBinding({ id: 'id-1', repositoryOwner: 'org-a' }),
      makeBinding({ id: 'id-2', repositoryOwner: 'org-b' }),
    ],
    state: 'reconcile-required',
  })
  const multiRepo = await browser.applyOne('pkg-a', { drive: false })
  assert.equal(multiRepo.status, 'failed')
  assert.match(multiRepo.detail ?? '', /named multiple repositories/)
})

test('applyOne resolves napi platforms and reconciles single-repo bindings', async t => {
  resetMocks(t)
  mockState.task.callImpl = async () => ({
    bindings: [
      makeBinding({
        id: 'id-1',
        repositoryName: 'vowen-registry',
        repositoryOwner: 'example-org',
        workflowFilename: 'publish-npm-packages.yml',
      }),
      makeBinding({
        environmentName: 'npm-publish',
        id: 'id-2',
        repositoryName: 'vowen-registry',
        repositoryOwner: 'example-org',
        workflowFilename: 'npm-publish-packages.yml',
      }),
    ],
    state: 'reconcile-required',
  })

  const dryRun = await browser.applyOne('@vowen-registry/pkg-a', {
    drive: false,
    resolveNapiPlatforms: async () => ['darwin-arm64'],
  })
  assert.equal(dryRun.status, 'planned')
  assert.ok(
    mockState.logs.some(
      l => l.level === 'log' && l.message.includes('trustedPublisher'),
    ),
  )

  const driveBlocked = await browser.applyOne('@vowen-registry/pkg-a', {
    drive: true,
    resolveNapiPlatforms: async () => [],
  })
  assert.equal(driveBlocked.status, 'failed')
  assert.match(
    driveBlocked.detail ?? '',
    /superseded publisher row requires deletion/,
  )
})

test('applyOne fails on legacy permission mismatch, ambiguous rows, and explicit single target mismatch', async t => {
  resetMocks(t)

  // Legacy permission mismatch (same identity, allowNpmPublish=true)
  mockState.task.callImpl = async () => ({
    current: makeBinding({
      allowNpmPublish: true,
      id: 'id-1',
    }),
    state: 'configured',
  })
  const permMismatch = await browser.applyOne('pkg-a', { drive: false })
  assert.equal(permMismatch.status, 'failed')
  assert.match(permMismatch.detail ?? '', /permission mismatch/)

  // Duplicate canonical rows -> ambiguous
  mockState.task.callImpl = async () => ({
    bindings: [makeBinding({ id: 'id-1' }), makeBinding({ id: 'id-2' })],
    state: 'reconcile-required',
  })
  const dupCanonical = await browser.applyOne('pkg-a', { drive: false })
  assert.equal(dupCanonical.status, 'failed')
  assert.match(dupCanonical.detail ?? '', /rows were ambiguous/)

  // Unrelated workflow -> bindings.length !== canonical + stale -> ambiguous
  mockState.task.callImpl = async () => ({
    current: makeBinding({
      id: 'id-1',
      workflowFilename: 'unrelated.yml',
    }),
    state: 'configured',
  })
  const unrelated = await browser.applyOne('pkg-a', { drive: false })
  assert.equal(unrelated.status, 'failed')
  assert.match(unrelated.detail ?? '', /rows were ambiguous/)

  // Legacy _local-not-for-reuse-provenance.yml and npm-publish.yml count as stale
  mockState.task.callImpl = async () => ({
    current: makeBinding({
      environmentName: 'npm-publish',
      id: 'id-1',
      workflowFilename: '_local-not-for-reuse-provenance.yml',
    }),
    state: 'configured',
  })
  const localLegacy = await browser.applyOne('pkg-a', { drive: false })
  assert.equal(localLegacy.status, 'planned')

  mockState.task.callImpl = async () => ({
    current: makeBinding({
      environmentName: 'npm-publish',
      id: 'id-1',
      workflowFilename: 'npm-publish.yml',
    }),
    state: 'configured',
  })
  const npmPublishLegacy = await browser.applyOne('pkg-a', { drive: false })
  assert.equal(npmPublishLegacy.status, 'planned')

  // Explicit single target pointing to different repo -> stale
  mockState.task.callImpl = async () => ({
    current: makeBinding({
      id: 'id-1',
      repositoryOwner: 'other-org',
    }),
    state: 'configured',
  })
  const explicitMismatch = await browser.applyOne('pkg-a', {
    drive: false,
    environmentOverride: 'publish-npm',
    repoOverride: 'example-org/demo-repo',
    workflowOverride: 'publish-npm.yml',
  })
  assert.equal(explicitMismatch.status, 'planned')
})

test('applyOne drives form preparation, fill, save, and reread verification across all form states', async t => {
  resetMocks(t)

  // Empty pkg hits authorization guard inside applyTrustedPublisherForm
  mockState.task.callImpl = async () => ({ state: 'unconfigured' })
  const emptyPkg = await browser.applyOne('', {
    drive: true,
    environmentOverride: 'publish-npm',
    repoOverride: 'example-org/demo-repo',
    workflowOverride: 'publish-npm.yml',
  })
  assert.equal(emptyPkg.status, 'failed')
  assert.match(emptyPkg.detail ?? '', /authorization is incomplete/)

  const runFormCase = async (
    responses: Array<Record<string, unknown> | Error>,
  ) => {
    let idx = 0
    mockState.task.callImpl = async () => {
      const next = responses[idx]
      idx += 1
      if (next instanceof Error) {
        throw next
      }
      return next ?? { state: 'unconfigured' }
    }
    return await browser.applyOne('pkg-a', {
      drive: true,
      environmentOverride: 'publish-npm',
      repoOverride: 'example-org/demo-repo',
      workflowOverride: 'publish-npm.yml',
    })
  }

  // form-missing -> mutationStarted false
  const formMissing = await runFormCase([
    { state: 'unconfigured' },
    { state: 'form-missing' },
  ])
  assert.equal(formMissing.status, 'failed')
  assert.match(formMissing.detail ?? '', /did not match the authorized target/)

  // add-selected -> provider-ambiguous -> false
  const providerAmbiguous = await runFormCase([
    { state: 'unconfigured' },
    { state: 'add-selected' },
    { state: 'provider-ambiguous' },
  ])
  assert.equal(providerAmbiguous.status, 'failed')

  // add-selected -> provider-selected -> wait_for throws -> false
  const waitThrows = await runFormCase([
    { state: 'unconfigured' },
    { state: 'add-selected' },
    { state: 'provider-selected' },
    new Error('timeout'),
  ])
  assert.equal(waitThrows.status, 'failed')

  // ready -> fill-unsettled -> false
  const fillFailed = await runFormCase([
    { state: 'unconfigured' },
    { state: 'ready' },
    { state: 'fill-unsettled' },
  ])
  assert.equal(fillFailed.status, 'failed')

  // ready -> filled -> save-ambiguous -> false
  const saveFailed = await runFormCase([
    { state: 'unconfigured' },
    { state: 'ready' },
    { state: 'filled' },
    { state: 'save-ambiguous' },
  ])
  assert.equal(saveFailed.status, 'failed')

  // ready -> filled -> saving -> reread throws
  const rereadThrows = await runFormCase([
    { state: 'unconfigured' },
    { state: 'ready' },
    { state: 'filled' },
    { state: 'saving' },
    new Error('network glitch'),
  ])
  assert.equal(rereadThrows.status, 'failed')
  assert.match(
    rereadThrows.detail ?? '',
    /Save may have occurred; reread failed/,
  )

  // ready -> filled -> saving -> partial save verification failure
  const partialSave = await runFormCase([
    { state: 'unconfigured' },
    { state: 'ready' },
    { state: 'filled' },
    { state: 'saving' },
    {
      current: makeBinding({ environmentName: 'wrong-env' }),
      state: 'configured',
    },
  ])
  assert.equal(partialSave.status, 'failed')
  assert.match(partialSave.detail ?? '', /PARTIALLY saved/)

  // Full happy path with add-selected -> provider-selected -> wait_for -> filled -> saving -> verified reread
  const appliedCreate = await runFormCase([
    { state: 'unconfigured' },
    { state: 'add-selected' },
    { state: 'provider-selected' },
    {},
    { state: 'filled' },
    { state: 'saving' },
    { current: makeBinding(), state: 'configured' },
  ])
  assert.equal(appliedCreate.status, 'applied')
  assert.ok(
    mockState.logs.some(
      l => l.level === 'success' && l.message.includes('applied + verified'),
    ),
  )

  // Conforms directly when binding matches desired
  const conforms = await runFormCase([
    { current: makeBinding({ id: 'id-1' }), state: 'configured' },
  ])
  assert.equal(conforms.status, 'conforms')
})

test('expandVowenRegistryWorklist logs only when --json is not set', async t => {
  resetMocks(t)
  process.argv = ['node', 'browser.mts', 'read', '--vowen-registry']
  const list1 = await browser.expandVowenRegistryWorklist()
  assert.deepEqual(list1, ['@vowen-registry/pkg-a', '@vowen-registry/pkg-b'])
  assert.equal(mockState.logs.length, 1)
  assert.match(mockState.logs[0]!.message, /expanded to 2/)

  mockState.logs = []
  process.argv = ['node', 'browser.mts', 'read', '--vowen-registry', '--json']
  const list2 = await browser.expandVowenRegistryWorklist()
  assert.deepEqual(list2, ['@vowen-registry/pkg-a', '@vowen-registry/pkg-b'])
  assert.equal(mockState.logs.length, 0)
})

test('main handles empty package list', async t => {
  resetMocks(t)
  process.argv = ['node', 'browser.mts', 'read']
  await browser.main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message === 'No packages named.',
    ),
  )
})

test('main delegates permissions mode to runTrustedPublisherPermissionMode', async t => {
  resetMocks(t)
  process.argv = [
    'node',
    'browser.mts',
    'permissions',
    '--manage-dist-tags',
    'pkg-a',
  ]
  const permResult = await browser.main()
  assert.deepEqual(permResult, { exitCode: 0, data: { ok: true } })
  assert.equal(mockState.permissionsCliCalls.length, 1)
})

test('main handles read mode with and without repo override and errors', async t => {
  resetMocks(t)
  process.argv = [
    'node',
    'browser.mts',
    'read',
    'pkg-ok',
    'pkg-err',
    '--repo',
    'example-org/demo-repo',
    '--workflow',
    'publish-npm.yml',
    '--environment',
    'publish-npm',
  ]
  mockState.task.callImpl = async (_tool, args) => {
    const arg = args['arg'] as { packageName?: string } | undefined
    if (arg?.packageName === 'pkg-err') {
      throw new Error('read boom')
    }
    return { current: makeBinding(), state: 'configured' }
  }
  await browser.main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'log' &&
        l.message.includes('pkg-ok') &&
        l.message.includes('pkg-err') &&
        l.message.includes('read boom'),
    ),
  )

  process.exitCode = undefined
  mockState.logs = []
  process.argv = ['node', 'browser.mts', 'read', 'pkg-ok']
  mockState.task.callImpl = async () => ({
    current: makeBinding(),
    state: 'configured',
  })
  await browser.main()
  assert.equal(process.exitCode, undefined)
})

test('main handles apply mode with --vowen-registry, caching napi platforms, and failures', async t => {
  resetMocks(t)
  process.argv = ['node', 'browser.mts', 'apply', '--vowen-registry', '--drive']
  mockState.worklistImpl = async () => [
    '@vowen-registry/pkg-a',
    '@vowen-registry/pkg-b',
    '@vowen-registry/pkg-skip',
  ]
  mockState.task.callImpl = async (tool, args) => {
    const arg = args['arg'] as { packageName?: string } | undefined
    if (arg?.packageName === '@vowen-registry/pkg-skip') {
      return { state: 'unconfigured' }
    }
    if (tool === 'eval') {
      return {
        current: makeBinding({
          id: 'id-1',
          repositoryName: 'vowen-registry',
          repositoryOwner: 'example-org',
          workflowFilename: 'publish-npm-packages.yml',
        }),
        state: 'configured',
      }
    }
    return {}
  }
  await browser.main()
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.publisherNapiCalls.length, 1)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'error' &&
        l.message.includes('@vowen-registry/pkg-skip: skipped'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'log' &&
        l.message.includes('Trusted-publisher drive summary:'),
    ),
  )

  // Dry-run apply with a failed package sets exitCode = 1
  mockState.logs = []
  process.argv = ['node', 'browser.mts', 'apply', 'pkg-fail']
  mockState.whoamiImpl = async () => undefined
  await browser.main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'error' && l.message.includes('pkg-fail: failed'),
    ),
  )
})

test('CLI entrypoint executes runMain when invoked directly', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tp-browser-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const targetUrl = ${JSON.stringify(BROWSER_URL)}
const argsUrl = ${JSON.stringify(ARGUMENTS_URL)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl) {
      if (specifier === '../../../../browser/browse/task.mts') {
        return { shortCircuit: true, url: 'mock:cli-browse' }
      }
      if (specifier === '../../auth-identity.mts') {
        return { shortCircuit: true, url: 'mock:cli-auth' }
      }
      if (specifier === '../../npm-browse-identity.mts') {
        return { shortCircuit: true, url: 'mock:cli-identity' }
      }
    }
    if ((context.parentURL === targetUrl || context.parentURL === argsUrl) && specifier === '../../../shared.mts') {
      return { shortCircuit: true, url: 'mock:cli-shared' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:cli-browse') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`export async function withBrowseTask(_opts, run) { return await run({ call: async () => ({ state: 'unconfigured' }), handoff: async () => ({ outcome: 'continued' }) }) }\`,
      }
    }
    if (url === 'mock:cli-auth') {
      return { format: 'module', shortCircuit: true, source: \`export async function npmWhoami() { return 'socket-bot' }\` }
    }
    if (url === 'mock:cli-identity') {
      return { format: 'module', shortCircuit: true, source: \`export async function verifyNpmBrowseIdentity() {}\` }
    }
    if (url === 'mock:cli-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`export const logger = { error() {}, fail() {}, info() {}, log() {}, substep() {}, success() {}, warn() {} }\`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
    'utf8',
  )

  const describeRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, BROWSER_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRes.status, 0)
  assert.match(
    describeRes.stdout,
    /reads and mass-applies the canonical npm trusted-publisher config/,
  )

  const runRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, BROWSER_PATH, 'read', 'pkg-a'],
    { encoding: 'utf8' },
  )
  assert.equal(runRes.status, 0)
})
