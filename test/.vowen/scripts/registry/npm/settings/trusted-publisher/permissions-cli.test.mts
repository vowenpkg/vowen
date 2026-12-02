import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { BrowseTask } from '../../../../../../../.vowen/scripts/browser/browse/task.mts'
import type { TrustedPublisherCliArgs } from '../../../../../../../.vowen/scripts/registry/npm/settings/trusted-publisher/arguments.mts'
import type { TrustedPublisherPermissionBinding } from '../../../../../../../.vowen/scripts/registry/npm/settings/trusted-publisher/permissions-types.mts'

interface CaptureCall {
  args: string[]
  cmd: string
  cwd: string
}

interface MockState {
  browseHandoffContinuedImpl: (value: unknown) => boolean
  logs: string[]
  runCaptureCalls: CaptureCall[]
  runCaptureImpl: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<{ code: number; stdout: string }>
  scratchCwd: string
  sleepCalls: number[]
  verifyIdentityCalls: Array<{ account: string; task: BrowseTask }>
  verifyIdentityImpl: (task: BrowseTask, account: string) => Promise<void>
  whoamiImpl: () => Promise<string | undefined>
  withBrowseTaskCalls: Array<Record<string, unknown>>
  withBrowseTaskImpl: (
    options: Record<string, unknown>,
    run: (task: BrowseTask) => Promise<unknown>,
  ) => Promise<unknown>
}

const TEMP_SCRATCH_DIR = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-npm-perm-cli-test-'),
)

const MOCK_KEY = Symbol.for('vowen.test.npmPermissionCliMocks')

function createDefaultBrowseTask(): BrowseTask {
  return {
    tabId: 42,
    async call<T = unknown>() {
      return {} as T
    },
    async close() {},
    async handoff() {
      return { outcome: 'continued' }
    },
    async navigate() {
      return {}
    },
  }
}

const mockState: MockState = {
  browseHandoffContinuedImpl: value =>
    typeof value === 'object' &&
    value !== null &&
    Reflect.get(value, 'outcome') === 'continued',
  logs: [],
  runCaptureCalls: [],
  runCaptureImpl: async () => ({ code: 0, stdout: '[]' }),
  scratchCwd: TEMP_SCRATCH_DIR,
  sleepCalls: [],
  verifyIdentityCalls: [],
  verifyIdentityImpl: async () => {},
  whoamiImpl: async () => 'vowen-bot',
  withBrowseTaskCalls: [],
  withBrowseTaskImpl: async (_options, run) =>
    await run(createDefaultBrowseTask()),
}

;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const PERMISSIONS_CLI_URL = pathToFileURL(
  path.resolve(
    process.cwd(),
    '.vowen/scripts/registry/npm/settings/trusted-publisher/permissions-cli.mts',
  ),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:perm-cli-timers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmPermissionCliMocks')]
          export async function sleep(ms) {
            state.sleepCalls.push(ms)
          }
        `,
      }
    }
    if (url === 'mock:perm-cli-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmPermissionCliMocks')]
          export function getScriptLogger() {
            return {
              info: msg => state.logs.push(msg),
              log: msg => state.logs.push(msg),
              warn: msg => state.logs.push(msg),
              error: msg => state.logs.push(msg),
              fail: msg => state.logs.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:perm-cli-browse-task') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmPermissionCliMocks')]
          export async function withBrowseTask(options, run) {
            state.withBrowseTaskCalls.push(options)
            return await state.withBrowseTaskImpl(options, run)
          }
        `,
      }
    }
    if (url === 'mock:perm-cli-registry-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmPermissionCliMocks')]
          export async function runCapture(cmd, args, cwd) {
            state.runCaptureCalls.push({ cmd, args, cwd })
            return await state.runCaptureImpl(cmd, args, cwd)
          }
        `,
      }
    }
    if (url === 'mock:perm-cli-npm-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmPermissionCliMocks')]
          export function npmScratchCwd() {
            return state.scratchCwd
          }
        `,
      }
    }
    if (url === 'mock:perm-cli-auth-identity') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmPermissionCliMocks')]
          export async function npmWhoami() {
            return await state.whoamiImpl()
          }
        `,
      }
    }
    if (url === 'mock:perm-cli-browse-identity') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmPermissionCliMocks')]
          export function browseHandoffContinued(value) {
            return state.browseHandoffContinuedImpl(value)
          }
          export async function verifyNpmBrowseIdentity(task, account) {
            state.verifyIdentityCalls.push({ task, account })
            return await state.verifyIdentityImpl(task, account)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === PERMISSIONS_CLI_URL) {
      if (specifier === '../../../../promises/timers.mts') {
        return { shortCircuit: true, url: 'mock:perm-cli-timers' }
      }
      if (specifier === '../../../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:perm-cli-script-output' }
      }
      if (specifier === '../../../../browser/browse/task.mts') {
        return { shortCircuit: true, url: 'mock:perm-cli-browse-task' }
      }
      if (specifier === '../../../shared.mts') {
        return { shortCircuit: true, url: 'mock:perm-cli-registry-shared' }
      }
      if (specifier === '../../shared.mts') {
        return { shortCircuit: true, url: 'mock:perm-cli-npm-shared' }
      }
      if (specifier === '../../auth-identity.mts') {
        return { shortCircuit: true, url: 'mock:perm-cli-auth-identity' }
      }
      if (specifier === '../../npm-browse-identity.mts') {
        return { shortCircuit: true, url: 'mock:perm-cli-browse-identity' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { runTrustedPublisherPermissionMode } =
  await import('../../../../../../../.vowen/scripts/registry/npm/settings/trusted-publisher/permissions-cli.mts')

test.after(() => {
  hooks.deregister()
  rmSync(TEMP_SCRATCH_DIR, { recursive: true, force: true })
})

function resetMocks(): void {
  mockState.browseHandoffContinuedImpl = value =>
    typeof value === 'object' &&
    value !== null &&
    Reflect.get(value, 'outcome') === 'continued'
  mockState.logs = []
  mockState.runCaptureCalls = []
  mockState.runCaptureImpl = async () => ({ code: 0, stdout: '[]' })
  mockState.sleepCalls = []
  mockState.verifyIdentityCalls = []
  mockState.verifyIdentityImpl = async () => {}
  mockState.whoamiImpl = async () => 'vowen-bot'
  mockState.withBrowseTaskCalls = []
  mockState.withBrowseTaskImpl = async (_options, run) =>
    await run(createDefaultBrowseTask())
}

function makeArgs(
  overrides: Partial<TrustedPublisherCliArgs> = {},
): TrustedPublisherCliArgs {
  return {
    drive: false,
    manageDistTags: true,
    mode: 'permissions',
    packages: [],
    vowenRegistry: false,
    ...overrides,
  }
}

function makeJsonRow(overrides: Record<string, unknown> = {}) {
  return {
    claims: {
      environment: 'npm-publish',
      repository: 'vowenpkg/vowen',
      workflow_ref: { file: 'publish.yml' },
    },
    id: 'cfg-1',
    permissions: ['createPackage', 'createStagedPackage'],
    type: 'github',
    ...overrides,
  }
}

function makeExpectedBinding(
  overrides: Partial<TrustedPublisherPermissionBinding> = {},
): TrustedPublisherPermissionBinding {
  return {
    environmentName: 'npm-publish',
    id: 'cfg-1',
    permissions: ['createPackage', 'createStagedPackage'],
    provider: 'github',
    repositoryName: 'vowen',
    repositoryOwner: 'jdalton',
    workflowFilename: 'publish.yml',
    ...overrides,
  }
}

function createScriptedTask(config: {
  evalResults: Array<Record<string, unknown>>
  handoffResult?: unknown
}): {
  evalCalls: Array<Record<string, unknown>>
  handoffReasons: string[]
  task: BrowseTask
} {
  const evalCalls: Array<Record<string, unknown>> = []
  const handoffReasons: string[] = []
  let index = 0
  const task: BrowseTask = {
    tabId: 9,
    async call<T = unknown>(_tool: string, args: Record<string, unknown> = {}) {
      evalCalls.push(args)
      const next = config.evalResults[index] ?? {}
      index += 1
      return next as T
    },
    async close() {},
    async handoff(reason: string) {
      handoffReasons.push(reason)
      return config.handoffResult ?? { outcome: 'continued' }
    },
    async navigate() {
      return {}
    },
  }
  return { evalCalls, handoffReasons, task }
}

test('runTrustedPublisherPermissionMode deduplicates packages, handles noop/planned, and sleeps between items', async () => {
  resetMocks()
  mockState.runCaptureImpl = async (_cmd, args) => {
    const pkg = args[2]
    if (pkg === 'pkg-noop') {
      return {
        code: 0,
        stdout: JSON.stringify([
          makeJsonRow({
            permissions: [
              'createPackage',
              'createStagedPackage',
              'manageDistTags',
            ],
          }),
        ]),
      }
    }
    return {
      code: 0,
      stdout: JSON.stringify([makeJsonRow()]),
    }
  }

  const res = await runTrustedPublisherPermissionMode({
    args: makeArgs({ drive: false }),
    packages: ['pkg-noop', 'pkg-noop', 'pkg-plan'],
  })

  assert.equal(res.exitCode, 0)
  assert.deepEqual(mockState.sleepCalls, [2000])
  assert.equal(mockState.runCaptureCalls.length, 2)
  assert.equal(mockState.runCaptureCalls[0]?.cwd, TEMP_SCRATCH_DIR)
  assert.deepEqual(res.data, {
    counts: { planned: 1, 'verified-noop': 1 },
    pendingPackages: ['pkg-plan'],
    results: [
      {
        action: 'noop',
        afterPermissions: [
          'createPackage',
          'createStagedPackage',
          'manageDistTags',
        ],
        beforePermissions: [
          'createPackage',
          'createStagedPackage',
          'manageDistTags',
        ],
        configId: 'cfg-1',
        outcome: 'verified-noop',
        packageName: 'pkg-noop',
        pending: false,
        phase: 'complete',
        saveMayHaveOccurred: false,
      },
      {
        action: 'edit-permissions',
        afterPermissions: [
          'createPackage',
          'createStagedPackage',
          'manageDistTags',
        ],
        beforePermissions: ['createPackage', 'createStagedPackage'],
        configId: 'cfg-1',
        outcome: 'planned',
        packageName: 'pkg-plan',
        pending: true,
        phase: 'plan',
        saveMayHaveOccurred: false,
      },
    ],
  })
  assert.equal(mockState.logs.length, 3)
})

test('runTrustedPublisherPermissionMode handles initial read errors, unreadable JSON, and blocked plans', async () => {
  resetMocks()
  const responses: Record<
    string,
    () => Promise<{ code: number; stdout: string }>
  > = {
    'pkg-auth-json': async () => ({
      code: 1,
      stdout: 'npm error {"error": "E401 Unauthorized"}',
    }),
    'pkg-auth-zero': async () => ({
      code: 0,
      stdout: '{"error": "EOTP required"}',
    }),
    'pkg-bad-json-err': async () => ({
      code: 1,
      stdout: 'prefix {not-valid-json',
    }),
    'pkg-blocked-plan': async () => ({
      code: 0,
      stdout: '[]',
    }),
    'pkg-non-error': async () => {
      throw 'raw string failure'
    },
    'pkg-reg-err': async () => ({
      code: 1,
      stdout: '{"error": "Package not found"}',
    }),
    'pkg-unreadable': async () => ({
      code: 0,
      stdout: JSON.stringify([
        { id: 'cfg-1', permissions: [123], type: 'github' },
      ]),
    }),
  }

  mockState.runCaptureImpl = async (_cmd, args) => await responses[args[2]!]!()

  // Non-auth failures do not break the loop
  const res1 = await runTrustedPublisherPermissionMode({
    args: makeArgs({ drive: true }),
    packages: [
      'pkg-reg-err',
      'pkg-bad-json-err',
      'pkg-unreadable',
      'pkg-non-error',
      'pkg-blocked-plan',
    ],
  })
  assert.equal(res1.exitCode, 1)
  const data1 = res1.data as {
    counts: Record<string, number>
    pendingPackages: string[]
    results: Array<{ outcome: string; phase: string; reason?: string }>
  }
  assert.deepEqual(data1.counts, { blocked: 5 })
  assert.equal(data1.pendingPackages.length, 5)
  assert.equal(data1.results[4]?.phase, 'pre-mutation-read')

  // Auth JSON error breaks early and leaves trailing packages pending
  resetMocks()
  mockState.runCaptureImpl = async (_cmd, args) => await responses[args[2]!]!()
  const res2 = await runTrustedPublisherPermissionMode({
    args: makeArgs(),
    packages: ['pkg-auth-json', 'pkg-blocked-plan'],
  })
  assert.equal(res2.exitCode, 1)
  const data2 = res2.data as {
    counts: Record<string, number>
    pendingPackages: string[]
    results: Array<{ outcome: string }>
  }
  assert.deepEqual(data2.counts, { 'auth-failed': 1 })
  assert.deepEqual(data2.pendingPackages, ['pkg-auth-json', 'pkg-blocked-plan'])
  assert.equal(mockState.sleepCalls.length, 0)

  // code 0 with error payload containing EOTP also triggers auth-failed
  resetMocks()
  mockState.runCaptureImpl = async (_cmd, args) => await responses[args[2]!]!()
  const res3 = await runTrustedPublisherPermissionMode({
    args: makeArgs(),
    packages: ['pkg-auth-zero'],
  })
  assert.equal(
    (res3.data as { results: Array<{ outcome: string }> }).results[0]?.outcome,
    'auth-failed',
  )
})

test('runTrustedPublisherPermissionMode detects changed-before-mutation on pre-mutation read', async () => {
  resetMocks()
  let readCount = 0
  mockState.runCaptureImpl = async () => {
    readCount += 1
    if (readCount === 1) {
      return { code: 0, stdout: JSON.stringify([makeJsonRow()]) }
    }
    return {
      code: 0,
      stdout: JSON.stringify([
        makeJsonRow({
          claims: {
            environment: 'other-env',
            repository: 'vowenpkg/vowen',
            workflow_ref: { file: 'publish.yml' },
          },
        }),
      ]),
    }
  }

  const res = await runTrustedPublisherPermissionMode({
    args: makeArgs({ drive: true }),
    packages: ['vowen'],
  })
  assert.equal(res.exitCode, 1)
  assert.deepEqual((res.data as { results: unknown[] }).results, [
    {
      action: 'blocked',
      afterPermissions: [
        'createPackage',
        'createStagedPackage',
        'manageDistTags',
      ],
      beforePermissions: ['createPackage', 'createStagedPackage'],
      configId: 'cfg-1',
      outcome: 'changed-before-mutation',
      packageName: 'vowen',
      pending: true,
      phase: 'pre-mutation-read',
      reason:
        'registry observation changed before mutation; rerun to plan from the fresh state',
      saveMayHaveOccurred: false,
    },
  ])
})

test('drive mode handles applyPermissionTask blocked, challenge, identity, and verified paths', async () => {
  // 1. Row selection fails
  resetMocks()
  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: JSON.stringify([makeJsonRow()]),
  })
  const selectFail = createScriptedTask({
    evalResults: [{ state: 'identity-ambiguous' }],
  })
  mockState.withBrowseTaskImpl = async (_opts, run) =>
    await run(selectFail.task)

  const resSelectFail = await runTrustedPublisherPermissionMode({
    args: makeArgs({ drive: true }),
    packages: ['vowen'],
  })
  assert.equal(resSelectFail.exitCode, 1)
  assert.equal(
    (
      resSelectFail.data as {
        results: Array<{
          outcome: string
          reason: string
          saveMayHaveOccurred: boolean
        }>
      }
    ).results[0]?.reason,
    'npm publisher row could not be bound (identity-ambiguous)',
  )
  assert.equal(
    (resSelectFail.data as { results: Array<{ saveMayHaveOccurred: boolean }> })
      .results[0]?.saveMayHaveOccurred,
    false,
  )

  // 2. Form save fails
  resetMocks()
  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: JSON.stringify([makeJsonRow()]),
  })
  const saveFail = createScriptedTask({
    evalResults: [{ state: 'edit-selected' }, { state: 'form-missing' }],
  })
  mockState.withBrowseTaskImpl = async (_opts, run) => await run(saveFail.task)

  const resSaveFail = await runTrustedPublisherPermissionMode({
    args: makeArgs({ drive: true }),
    packages: ['vowen'],
  })
  assert.equal(
    (
      resSaveFail.data as {
        results: Array<{ outcome: string; reason: string }>
      }
    ).results[0]?.reason,
    'npm permission form could not be saved (form-missing)',
  )

  // 3. Handoff does not continue -> challenge (breaks loop)
  resetMocks()
  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: JSON.stringify([makeJsonRow()]),
  })
  const handoffFail = createScriptedTask({
    evalResults: [{ state: 'edit-selected' }, { state: 'saving' }],
    handoffResult: { outcome: 'cancelled' },
  })
  mockState.withBrowseTaskImpl = async (_opts, run) =>
    await run(handoffFail.task)

  const resChallenge = await runTrustedPublisherPermissionMode({
    args: makeArgs({ drive: true }),
    packages: ['vowen', 'vowen-2'],
  })
  assert.equal(resChallenge.exitCode, 1)
  assert.deepEqual(
    (resChallenge.data as { pendingPackages: string[] }).pendingPackages,
    ['vowen', 'vowen-2'],
  )
  assert.equal(
    (
      resChallenge.data as {
        results: Array<{
          outcome: string
          phase: string
          saveMayHaveOccurred: boolean
        }>
      }
    ).results[0]?.outcome,
    'challenge',
  )
  assert.equal(
    (resChallenge.data as { results: Array<{ saveMayHaveOccurred: boolean }> })
      .results[0]?.saveMayHaveOccurred,
    true,
  )

  // 4. Full verified happy path
  resetMocks()
  let reads = 0
  mockState.runCaptureImpl = async () => {
    reads += 1
    if (reads <= 2) {
      return { code: 0, stdout: JSON.stringify([makeJsonRow()]) }
    }
    return {
      code: 0,
      stdout: JSON.stringify([
        makeJsonRow({
          permissions: [
            'createPackage',
            'createStagedPackage',
            'manageDistTags',
          ],
        }),
      ]),
    }
  }
  const happy = createScriptedTask({
    evalResults: [{ state: 'edit-selected' }, { state: 'saving' }],
    handoffResult: { outcome: 'continued' },
  })
  mockState.withBrowseTaskImpl = async (_opts, run) => await run(happy.task)

  const resVerified = await runTrustedPublisherPermissionMode({
    args: makeArgs({ drive: true }),
    packages: ['@scope/vowen'],
  })
  assert.equal(resVerified.exitCode, 0)
  assert.equal(
    mockState.withBrowseTaskCalls[0]?.['targetUrl'],
    'https://www.npmjs.com/package/%40scope%2Fvowen/access',
  )
  assert.equal(mockState.verifyIdentityCalls.length, 2)
  assert.deepEqual((resVerified.data as { results: unknown[] }).results, [
    {
      action: 'edit-permissions',
      afterPermissions: [
        'createPackage',
        'createStagedPackage',
        'manageDistTags',
      ],
      beforePermissions: ['createPackage', 'createStagedPackage'],
      configId: 'cfg-1',
      outcome: 'verified',
      packageName: '@scope/vowen',
      pending: false,
      phase: 'complete',
      saveMayHaveOccurred: true,
    },
  ])
})

test('drive mode handles whoami unavailable, browser exceptions, and post-mutation readback failures', async () => {
  // 1. npmWhoami returns undefined
  resetMocks()
  mockState.whoamiImpl = async () => undefined
  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: JSON.stringify([makeJsonRow()]),
  })
  const resNoWhoami = await runTrustedPublisherPermissionMode({
    args: makeArgs({ drive: true }),
    packages: ['vowen'],
  })
  assert.equal(
    (resNoWhoami.data as { results: Array<{ outcome: string; phase: string }> })
      .results[0]?.outcome,
    'unknown',
  )
  assert.equal(
    (resNoWhoami.data as { results: Array<{ phase: string }> }).results[0]
      ?.phase,
    'mutation',
  )

  // 2. Browser throws auth error (e.g. session expired)
  resetMocks()
  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: JSON.stringify([makeJsonRow()]),
  })
  mockState.withBrowseTaskImpl = async () => {
    throw new Error('npm session expired during browse')
  }
  const resBrowserAuth = await runTrustedPublisherPermissionMode({
    args: makeArgs({ drive: true }),
    packages: ['vowen'],
  })
  assert.equal(
    (resBrowserAuth.data as { results: Array<{ outcome: string }> }).results[0]
      ?.outcome,
    'auth-failed',
  )

  // 3. Post-mutation read throws auth failure
  resetMocks()
  let readIdx = 0
  mockState.runCaptureImpl = async () => {
    readIdx += 1
    if (readIdx <= 2) {
      return { code: 0, stdout: JSON.stringify([makeJsonRow()]) }
    }
    return { code: 1, stdout: '{"error": "E401"}' }
  }
  const happyTask = createScriptedTask({
    evalResults: [{ state: 'edit-selected' }, { state: 'saving' }],
  })
  mockState.withBrowseTaskImpl = async (_opts, run) => await run(happyTask.task)

  const resPostAuth = await runTrustedPublisherPermissionMode({
    args: makeArgs({ drive: true }),
    packages: ['vowen'],
  })
  assert.equal(
    (resPostAuth.data as { results: Array<{ outcome: string; phase: string }> })
      .results[0]?.outcome,
    'auth-failed',
  )
  assert.equal(
    (resPostAuth.data as { results: Array<{ phase: string }> }).results[0]
      ?.phase,
    'post-mutation-read',
  )

  // 4. Post-mutation read throws non-auth failure
  resetMocks()
  readIdx = 0
  mockState.runCaptureImpl = async () => {
    readIdx += 1
    if (readIdx <= 2) {
      return { code: 0, stdout: JSON.stringify([makeJsonRow()]) }
    }
    return { code: 1, stdout: 'network timeout' }
  }
  const happyTask2 = createScriptedTask({
    evalResults: [{ state: 'edit-selected' }, { state: 'saving' }],
  })
  mockState.withBrowseTaskImpl = async (_opts, run) =>
    await run(happyTask2.task)

  const resPostFail = await runTrustedPublisherPermissionMode({
    args: makeArgs({ drive: true }),
    packages: ['vowen'],
  })
  assert.equal(
    (resPostFail.data as { results: Array<{ outcome: string; phase: string }> })
      .results[0]?.outcome,
    'unknown',
  )
  assert.equal(
    (resPostFail.data as { results: Array<{ phase: string }> }).results[0]
      ?.phase,
    'post-mutation-read',
  )

  // 5. Post-mutation read returns unchanged permissions -> registry-readback-mismatch
  resetMocks()
  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: JSON.stringify([makeJsonRow()]),
  })
  const happyTask3 = createScriptedTask({
    evalResults: [{ state: 'edit-selected' }, { state: 'saving' }],
  })
  mockState.withBrowseTaskImpl = async (_opts, run) =>
    await run(happyTask3.task)

  const resMismatch = await runTrustedPublisherPermissionMode({
    args: makeArgs({ drive: true }),
    packages: ['vowen'],
  })
  assert.equal(
    (
      resMismatch.data as {
        results: Array<{ outcome: string; reason: string }>
      }
    ).results[0]?.outcome,
    'registry-readback-mismatch',
  )
  assert.equal(
    (resMismatch.data as { results: Array<{ reason: string }> }).results[0]
      ?.reason,
    'browser and registry reads did not prove the permission edit',
  )
})

test('parsePermissionMutationResult and verifyPermissionMutation handle scripted raw browse payloads', async () => {
  const invalidPayloads: unknown[] = [
    null,
    'not-an-object',
    { state: 'verified', verified: true, mutated: true, current: null },
    {
      state: 'verified',
      verified: true,
      mutated: true,
      current: { ...makeExpectedBinding(), permissions: [123] },
    },
    { state: 'blocked', verified: false, mutated: true, reason: 'bad' },
    { state: 'unknown', verified: false, mutated: false, reason: 'bad' },
    { state: 'other', verified: false, mutated: false, reason: 'bad' },
  ]

  for (const payload of invalidPayloads) {
    resetMocks()
    mockState.runCaptureImpl = async () => ({
      code: 0,
      stdout: JSON.stringify([makeJsonRow()]),
    })
    mockState.withBrowseTaskImpl = async () => payload

    const res = await runTrustedPublisherPermissionMode({
      args: makeArgs({ drive: true }),
      packages: ['vowen'],
    })
    assert.equal(
      (res.data as { results: Array<{ outcome: string; phase: string }> })
        .results[0]?.outcome,
      'unknown',
    )
    assert.equal(
      (res.data as { results: Array<{ phase: string }> }).results[0]?.phase,
      'mutation',
    )
  }

  // Valid unknown payload enters verifyPermissionMutation and keeps mutation.reason
  resetMocks()
  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: JSON.stringify([makeJsonRow()]),
  })
  mockState.withBrowseTaskImpl = async () => ({
    mutated: true,
    reason: 'save response timed out',
    state: 'unknown',
    verified: false,
  })
  const resUnknown = await runTrustedPublisherPermissionMode({
    args: makeArgs({ drive: true }),
    packages: ['vowen'],
  })
  assert.deepEqual((resUnknown.data as { results: unknown[] }).results[0], {
    action: 'edit-permissions',
    afterPermissions: [
      'createPackage',
      'createStagedPackage',
      'manageDistTags',
    ],
    beforePermissions: ['createPackage', 'createStagedPackage'],
    configId: 'cfg-1',
    outcome: 'unknown',
    packageName: 'vowen',
    pending: true,
    phase: 'post-mutation-read',
    reason: 'save response timed out',
    saveMayHaveOccurred: true,
  })

  // Valid verified payload via direct mock return
  resetMocks()
  let readCount = 0
  mockState.runCaptureImpl = async () => {
    readCount += 1
    if (readCount <= 2) {
      return { code: 0, stdout: JSON.stringify([makeJsonRow()]) }
    }
    return {
      code: 0,
      stdout: JSON.stringify([
        makeJsonRow({
          permissions: [
            'createPackage',
            'createStagedPackage',
            'manageDistTags',
          ],
        }),
      ]),
    }
  }
  mockState.withBrowseTaskImpl = async () => ({
    current: makeExpectedBinding(),
    mutated: true,
    state: 'verified',
    verified: true,
  })
  const resDirectVerified = await runTrustedPublisherPermissionMode({
    args: makeArgs({ drive: true }),
    packages: ['vowen'],
  })
  assert.equal(
    (resDirectVerified.data as { results: Array<{ outcome: string }> })
      .results[0]?.outcome,
    'verified',
  )
})
