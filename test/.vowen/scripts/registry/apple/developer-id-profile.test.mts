import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import * as realOs from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import type { BrowseTask } from '../../../../../.vowen/scripts/browser/browse/task.mts'
import { withEnv } from '../../../../../.vowen/scripts/env/rewire.mts'
import { ScriptExit } from '../../../../../.vowen/scripts/process/script-result.mts'
import type { DeveloperIdProfileConfig } from '../../../../../.vowen/scripts/registry/apple/developer-id-profile-config.mts'
import type {
  DeveloperIdProfileSnapshot,
  InspectedDeveloperIdProfile,
} from '../../../../../.vowen/scripts/registry/apple/developer-id-profile-file.mts'
import type {
  DeveloperIdProfileDecision,
  DeveloperIdProfilePlanInput,
} from '../../../../../.vowen/scripts/registry/apple/developer-id-profile-plan.mts'

interface LogEntry {
  level: 'error' | 'fail' | 'log' | 'success' | 'warn'
  message: string
}

interface ProfileMockState {
  browseCloses: number
  browseHandoffs: Array<{ reason: string; timeoutMs?: number | undefined }>
  browseTask: BrowseTask
  decidePlanImpl?:
    | ((input: DeveloperIdProfilePlanInput) => DeveloperIdProfileDecision)
    | undefined
  deleteProfileCalls: string[]
  deleteProfileImpl: (task: BrowseTask, profileName: string) => Promise<void>
  downloadCalls: Array<{ downloadPath: string; profileName: string }>
  downloadImpl: (
    task: BrowseTask,
    options: { downloadPath: string; profileName: string },
  ) => Promise<string>
  driveAppIdCalls: Array<{ bundleIdentifier: string; description: string }>
  driveAppIdImpl: (
    task: BrowseTask,
    options: { bundleIdentifier: string; description: string },
  ) => Promise<void>
  driveProfileCalls: Array<{
    bundleIdentifier: string
    certificateLabel: string
    downloadPath: string
    profileName: string
  }>
  driveProfileImpl: (
    task: BrowseTask,
    options: {
      bundleIdentifier: string
      certificateLabel: string
      downloadPath: string
      profileName: string
    },
  ) => Promise<string>
  exportSecretCalls: Array<{
    inspected: InspectedDeveloperIdProfile
    outputPath: string
  }>
  exportSecretImpl: (config: {
    inspected: InspectedDeveloperIdProfile
    outputPath: string
  }) => Promise<string>
  findIdentityCalls: Array<{ cwd: string; label: string }>
  findIdentityImpl: (config: {
    cwd: string
    label: string
  }) => Promise<{ hasValidIdentity: boolean; stdout: string }>
  handoffImpl: (reason: string, timeoutMs?: number) => Promise<unknown>
  homedir: string
  inspectCalls: Array<{
    expected: DeveloperIdProfileConfig
    identityFingerprint?: string | undefined
    inputPath: string
    teamId: string
  }>
  inspectImpl: (config: {
    expected: DeveloperIdProfileConfig
    identityFingerprint?: string | undefined
    inputPath: string
    teamId: string
  }) => Promise<InspectedDeveloperIdProfile>
  logs: LogEntry[]
  openAppleSessionCalls: number
  readAppIdStateCalls: string[]
  readAppIdStateImpl: (
    task: BrowseTask,
    bundleIdentifier: string,
  ) => Promise<'absent' | 'ambiguous' | 'ready' | 'signed-out' | 'unreadable'>
  readAppIdTeamCalls: string[]
  readAppIdTeamImpl: (
    task: BrowseTask,
    bundleIdentifier: string,
  ) => Promise<{
    state: 'ready' | 'signed-out' | 'unreadable'
    teamId: string
  }>
  readProfileListCalls: string[]
  readProfileListImpl: (
    task: BrowseTask,
    profileName: string,
  ) => Promise<'absent' | 'ambiguous' | 'present' | 'signed-out' | 'unreadable'>
  realOs: typeof realOs
  rootPath: string
  scriptArgs: string[]
}

const TEMP_HOME = mkdtempSync(
  path.join(realOs.tmpdir(), 'vowen-dev-id-profile-home-'),
)
const TEMP_ROOT = mkdtempSync(
  path.join(realOs.tmpdir(), 'vowen-dev-id-profile-root-'),
)
const TEAM_ID = 'TEAM123456'
const VALID_HASH = '0123456789ABCDEF0123456789ABCDEF01234567'
const IDENTITY_LABEL = `Developer ID Application: Vowen Inc. (${TEAM_ID})`
const MOCK_KEY = Symbol.for('vowen.test.appleDevIdProfileMocks')

mkdirSync(path.join(TEMP_ROOT, '.config', 'repo'), { recursive: true })
writeFileSync(
  path.join(TEMP_ROOT, '.config', 'repo', 'vowen.json'),
  JSON.stringify({
    schemaVersion: 1,
    repoName: 'vowen-app',
    repo: { type: 'solo' },
    build: { from: 'github-release', type: 'binary' },
    apple: {
      developerIdProfile: {
        bundleIdentifier: 'com.vowen.desktop',
      },
    },
  }),
)

function makeInspectedProfile(
  overrides: Partial<InspectedDeveloperIdProfile['summary']> = {},
): InspectedDeveloperIdProfile {
  return {
    bytes: Buffer.from('mock-provisioning-profile'),
    summary: {
      bundleIdentifier: 'com.vowen.desktop',
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
      name: 'vowen-app Developer ID',
      sha256: 'abc123sha256',
      teamId: TEAM_ID,
      uuid: '11111111-2222-3333-4444-555555555555',
      ...overrides,
    },
  }
}

const mockState: ProfileMockState = {
  browseCloses: 0,
  browseHandoffs: [],
  browseTask: {
    tabId: 1,
    async call<T = unknown>(): Promise<T> {
      return {} as T
    },
    async close(): Promise<void> {
      mockState.browseCloses += 1
    },
    async handoff(reason: string, timeoutMs?: number): Promise<unknown> {
      mockState.browseHandoffs.push({ reason, timeoutMs })
      return await mockState.handoffImpl(reason, timeoutMs)
    },
    async navigate(): Promise<unknown> {
      return { ok: true }
    },
  },
  decidePlanImpl: undefined,
  deleteProfileCalls: [],
  deleteProfileImpl: async () => {},
  downloadCalls: [],
  downloadImpl: async (_task, options) => options.downloadPath,
  driveAppIdCalls: [],
  driveAppIdImpl: async () => {},
  driveProfileCalls: [],
  driveProfileImpl: async (_task, options) => options.downloadPath,
  exportSecretCalls: [],
  exportSecretImpl: async ({ outputPath }) => outputPath,
  findIdentityCalls: [],
  findIdentityImpl: async () => ({
    hasValidIdentity: true,
    stdout: `  1) ${VALID_HASH} "${IDENTITY_LABEL}"\n     1 valid identities found\n`,
  }),
  handoffImpl: async () => ({ outcome: 'continued' }),
  homedir: TEMP_HOME,
  inspectCalls: [],
  inspectImpl: async () => makeInspectedProfile(),
  logs: [],
  openAppleSessionCalls: 0,
  readAppIdStateCalls: [],
  readAppIdStateImpl: async () => 'ready',
  readAppIdTeamCalls: [],
  readAppIdTeamImpl: async () => ({ state: 'ready', teamId: TEAM_ID }),
  readProfileListCalls: [],
  readProfileListImpl: async () => 'present',
  realOs,
  rootPath: TEMP_ROOT,
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const appleSignUrl = new URL(
  '../../../../../.vowen/scripts/apple/sign.mts',
  import.meta.url,
).href
const profileFileUrl = new URL(
  '../../../../../.vowen/scripts/registry/apple/developer-id-profile-file.mts',
  import.meta.url,
).href
const profilePlanUrl = new URL(
  '../../../../../.vowen/scripts/registry/apple/developer-id-profile-plan.mts',
  import.meta.url,
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:prof-os') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.appleDevIdProfileMocks')]
          export default {
            ...state.realOs,
            homedir: () => state.homedir,
          }
        `,
      }
    }
    if (url === 'mock:prof-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.appleDevIdProfileMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
        `,
      }
    }
    if (url === 'mock:prof-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.appleDevIdProfileMocks')]
          export const logger = {
            log: message => state.logs.push({ level: 'log', message }),
            warn: message => state.logs.push({ level: 'warn', message }),
            error: message => state.logs.push({ level: 'error', message }),
            fail: message => state.logs.push({ level: 'fail', message }),
            success: message => state.logs.push({ level: 'success', message }),
          }
          export const rootPath = state.rootPath
        `,
      }
    }
    if (url === 'mock:prof-cert') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import path from 'node:path'
          const state = globalThis[Symbol.for('vowen.test.appleDevIdProfileMocks')]
          export const RUN_DIR = path.join(state.homedir, '.vowen', 'apple-developer-id-runs')
          export async function openAppleSession() {
            state.openAppleSessionCalls += 1
            return state.browseTask
          }
        `,
      }
    }
    if (url === 'mock:prof-keychain') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.appleDevIdProfileMocks')]
          export async function findCodesigningIdentity(config) {
            state.findIdentityCalls.push(config)
            return await state.findIdentityImpl(config)
          }
        `,
      }
    }
    if (url === 'mock:prof-file') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { DeveloperIdProfileValidationError } from ${JSON.stringify(profileFileUrl)}
          const state = globalThis[Symbol.for('vowen.test.appleDevIdProfileMocks')]
          export async function inspectDeveloperIdProfile(config) {
            state.inspectCalls.push(config)
            return await state.inspectImpl(config)
          }
          export async function exportDeveloperIdProfileSecret(config) {
            state.exportSecretCalls.push(config)
            return await state.exportSecretImpl(config)
          }
        `,
      }
    }
    if (url === 'mock:prof-client') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.appleDevIdProfileMocks')]
          export async function deleteDeveloperIdProfile(task, profileName) {
            state.deleteProfileCalls.push(profileName)
            return await state.deleteProfileImpl(task, profileName)
          }
          export async function downloadDeveloperIdProfile(task, options) {
            state.downloadCalls.push(options)
            return await state.downloadImpl(task, options)
          }
          export async function driveAppIdentifierRegistration(task, options) {
            state.driveAppIdCalls.push(options)
            return await state.driveAppIdImpl(task, options)
          }
          export async function driveDeveloperIdProfileCreation(task, options) {
            state.driveProfileCalls.push(options)
            return await state.driveProfileImpl(task, options)
          }
          export async function readAppIdentifierState(task, bundleIdentifier) {
            state.readAppIdStateCalls.push(bundleIdentifier)
            return await state.readAppIdStateImpl(task, bundleIdentifier)
          }
          export async function readAppIdentifierTeam(task, bundleIdentifier) {
            state.readAppIdTeamCalls.push(bundleIdentifier)
            return await state.readAppIdTeamImpl(task, bundleIdentifier)
          }
          export async function readProfileListState(task, profileName) {
            state.readProfileListCalls.push(profileName)
            return await state.readProfileListImpl(task, profileName)
          }
        `,
      }
    }
    if (url === 'mock:prof-plan') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import {
            decideDeveloperIdProfilePlan as realDecide,
            renderDeveloperIdProfilePlan,
          } from ${JSON.stringify(profilePlanUrl)}
          const state = globalThis[Symbol.for('vowen.test.appleDevIdProfileMocks')]
          export { renderDeveloperIdProfilePlan }
          export function decideDeveloperIdProfilePlan(input) {
            return state.decidePlanImpl ? state.decidePlanImpl(input) : realDecide(input)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../../vowen-schema.mts' &&
      context.parentURL?.endsWith('/developer-id-profile-config.mts')
    ) {
      return {
        shortCircuit: true,
        url: new URL('../../vowen/schema.mts', context.parentURL).href,
      }
    }
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/registry/apple/developer-id-profile.mts',
      )
    ) {
      if (specifier === '../../apple-sign.mts') {
        return { shortCircuit: true, url: appleSignUrl }
      }
      if (specifier === 'node:os') {
        return { shortCircuit: true, url: 'mock:prof-os' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:prof-script-output' }
      }
      if (specifier === '../shared.mts') {
        return { shortCircuit: true, url: 'mock:prof-shared' }
      }
      if (specifier === './developer-id-cert.mts') {
        return { shortCircuit: true, url: 'mock:prof-cert' }
      }
      if (specifier === './keychain-csr.mts') {
        return { shortCircuit: true, url: 'mock:prof-keychain' }
      }
      if (specifier === './developer-id-profile-file.mts') {
        return { shortCircuit: true, url: 'mock:prof-file' }
      }
      if (specifier === './developer-id-profile-client.mts') {
        return { shortCircuit: true, url: 'mock:prof-client' }
      }
      if (specifier === './developer-id-profile-plan.mts') {
        return { shortCircuit: true, url: 'mock:prof-plan' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { DeveloperIdProfileValidationError } = await import(profileFileUrl)
const {
  PROFILE_RUN_DIR,
  SCRIPT_META,
  main,
  parseDeveloperIdProfileArgs,
  runDeveloperIdProfileCreate,
  runDeveloperIdProfileStatus,
} =
  await import('../../../../../.vowen/scripts/registry/apple/developer-id-profile.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(TEMP_HOME, { recursive: true, force: true })
  rmSync(TEMP_ROOT, { recursive: true, force: true })
})

function resetMocks(): void {
  mockState.browseCloses = 0
  mockState.browseHandoffs.length = 0
  mockState.decidePlanImpl = undefined
  mockState.deleteProfileCalls.length = 0
  mockState.deleteProfileImpl = async () => {}
  mockState.downloadCalls.length = 0
  mockState.downloadImpl = async (_task, options) => options.downloadPath
  mockState.driveAppIdCalls.length = 0
  mockState.driveAppIdImpl = async () => {}
  mockState.driveProfileCalls.length = 0
  mockState.driveProfileImpl = async (_task, options) => options.downloadPath
  mockState.exportSecretCalls.length = 0
  mockState.exportSecretImpl = async ({ outputPath }) => outputPath
  mockState.findIdentityCalls.length = 0
  mockState.findIdentityImpl = async () => ({
    hasValidIdentity: true,
    stdout: `  1) ${VALID_HASH} "${IDENTITY_LABEL}"\n     1 valid identities found\n`,
  })
  mockState.handoffImpl = async () => ({ outcome: 'continued' })
  mockState.inspectCalls.length = 0
  mockState.inspectImpl = async () => makeInspectedProfile()
  mockState.logs.length = 0
  mockState.openAppleSessionCalls = 0
  mockState.readAppIdStateCalls.length = 0
  mockState.readAppIdStateImpl = async () => 'ready'
  mockState.readAppIdTeamCalls.length = 0
  mockState.readAppIdTeamImpl = async () => ({
    state: 'ready',
    teamId: TEAM_ID,
  })
  mockState.readProfileListCalls.length = 0
  mockState.readProfileListImpl = async () => 'present'
  mockState.scriptArgs = []
}

function withTeamEnv<T>(fn: () => Promise<T>): Promise<T> {
  return withEnv({ APPLE_TEAM_ID: TEAM_ID }, fn)
}

test('PROFILE_RUN_DIR and SCRIPT_META expose expected configuration', () => {
  assert.equal(
    PROFILE_RUN_DIR,
    path.join(TEMP_HOME, '.vowen', 'apple-developer-id-runs', 'profiles'),
  )
  assert.equal(SCRIPT_META.json, 'result')
  assert.match(SCRIPT_META.describe, /Developer ID provisioning profile/)
  assert.match(SCRIPT_META.help ?? '', /--replace is valid only/)
})

test('parseDeveloperIdProfileArgs parses valid invocations', () => {
  resetMocks()
  assert.deepEqual(parseDeveloperIdProfileArgs(['status']), {
    drive: false,
    inputPath: undefined,
    mode: 'status',
    outputPath: undefined,
    replace: false,
  })
  assert.deepEqual(
    parseDeveloperIdProfileArgs(['create', '--drive', '--replace']),
    {
      drive: true,
      inputPath: undefined,
      mode: 'create',
      outputPath: undefined,
      replace: true,
    },
  )
  assert.deepEqual(
    parseDeveloperIdProfileArgs([
      'validate',
      '--input',
      '/tmp/app.provisionprofile',
    ]),
    {
      drive: false,
      inputPath: '/tmp/app.provisionprofile',
      mode: 'validate',
      outputPath: undefined,
      replace: false,
    },
  )
  assert.deepEqual(
    parseDeveloperIdProfileArgs([
      'export-secret',
      '--input',
      '/tmp/app.provisionprofile',
      '--output',
      '/tmp/out.b64',
    ]),
    {
      drive: false,
      inputPath: '/tmp/app.provisionprofile',
      mode: 'export-secret',
      outputPath: '/tmp/out.b64',
      replace: false,
    },
  )
})

test('parseDeveloperIdProfileArgs aborts on invalid flags, modes, or combinations', () => {
  const invalidCases = [
    ['--unknown'],
    [],
    ['bogus'],
    ['status', 'extra'],
    ['validate'],
    ['export-secret'],
    ['status', '--drive'],
    ['validate', '--input', 'a.provisionprofile', '--replace'],
    ['create', '--replace'],
  ]
  for (const argv of invalidCases) {
    resetMocks()
    assert.throws(
      () => parseDeveloperIdProfileArgs(argv),
      (err: unknown) => err instanceof ScriptExit && err.exitCode === 1,
    )
    assert.equal(mockState.logs.at(-1)?.level, 'fail')
    assert.match(mockState.logs.at(-1)?.message ?? '', /^Usage: /)
  }
})

test('status fails when signing identity is missing or unparseable', async () => {
  resetMocks()
  mockState.findIdentityImpl = async () => ({
    hasValidIdentity: false,
    stdout: '',
  })
  await assert.rejects(
    () => withTeamEnv(() => runDeveloperIdProfileStatus()),
    /Developer ID profile automation requires one valid signing identity/,
  )

  resetMocks()
  mockState.findIdentityImpl = async () => ({
    hasValidIdentity: true,
    stdout: 'no matching identity row',
  })
  await assert.rejects(
    () => withTeamEnv(() => runDeveloperIdProfileStatus()),
    /Developer ID profile automation requires one valid signing identity/,
  )
})

test('ensurePortalTeam handles signed-out handoff and team-switcher handoff', async () => {
  // Signed-out and handoff aborted
  resetMocks()
  mockState.readAppIdTeamImpl = async () => ({
    state: 'signed-out',
    teamId: '',
  })
  mockState.handoffImpl = async () => ({ outcome: 'cancelled' })
  await assert.rejects(
    () => withTeamEnv(() => runDeveloperIdProfileStatus()),
    /Apple profile automation requires sign-in/,
  )
  assert.equal(mockState.browseCloses, 1)

  // Signed-out -> handoff continued -> team matches
  resetMocks()
  let teamReads = 0
  mockState.readAppIdTeamImpl = async () => {
    teamReads += 1
    return teamReads === 1
      ? { state: 'signed-out', teamId: '' }
      : { state: 'ready', teamId: TEAM_ID }
  }
  mockState.handoffImpl = async () => ({ outcome: 'continued' })
  assert.equal(await withTeamEnv(() => runDeveloperIdProfileStatus()), 0)
  assert.equal(mockState.browseHandoffs.length, 1)
  assert.equal(mockState.browseCloses, 1)

  // Wrong team initially -> switcher handoff continued -> team matches
  resetMocks()
  let switchReads = 0
  mockState.readAppIdTeamImpl = async () => {
    switchReads += 1
    return switchReads === 1
      ? { state: 'ready', teamId: 'WRONGTEAM1' }
      : { state: 'ready', teamId: TEAM_ID }
  }
  assert.equal(await withTeamEnv(() => runDeveloperIdProfileStatus()), 0)
  assert.equal(mockState.browseHandoffs.length, 1)
  assert.match(mockState.browseHandoffs[0]?.reason ?? '', /account switcher/)

  // Wrong team initially -> switcher handoff aborted -> throws
  resetMocks()
  mockState.readAppIdTeamImpl = async () => ({
    state: 'ready',
    teamId: 'WRONGTEAM1',
  })
  mockState.handoffImpl = async () => ({ outcome: 'aborted' })
  await assert.rejects(
    () => withTeamEnv(() => runDeveloperIdProfileStatus()),
    /Apple profile automation selected the wrong team/,
  )
  assert.equal(mockState.browseCloses, 1)
})

test('runDeveloperIdProfileStatus reports ready and non-ready states accurately', async () => {
  // Ready app ID + ready profile -> exit 0 and summary logged
  resetMocks()
  assert.equal(await withTeamEnv(() => runDeveloperIdProfileStatus()), 0)
  assert.deepEqual(
    mockState.logs.map(entry => entry.message),
    [
      'app id: ready',
      'provisioning profile: ready',
      'profile: vowen-app Developer ID',
      `app id: ${TEAM_ID}.com.vowen.desktop`,
      'expires: 2030-01-01T00:00:00.000Z',
      'uuid: 11111111-2222-3333-4444-555555555555',
      'sha256: abc123sha256',
    ],
  )
  assert.equal(mockState.browseCloses, 1)

  // Ready profile but absent app ID -> exit 1
  resetMocks()
  mockState.readAppIdStateImpl = async () => 'absent'
  assert.equal(await withTeamEnv(() => runDeveloperIdProfileStatus()), 1)
  assert.equal(mockState.logs[0]?.message, 'app id: absent')
  assert.equal(mockState.logs[1]?.message, 'provisioning profile: ready')

  // Absent, ambiguous, and unreadable/signed-out profile states
  for (const [listState, expectedState] of [
    ['absent', 'absent'],
    ['ambiguous', 'ambiguous'],
    ['unreadable', 'unreadable'],
    ['signed-out', 'unreadable'],
  ] as const) {
    resetMocks()
    mockState.readProfileListImpl = async () => listState
    assert.equal(await withTeamEnv(() => runDeveloperIdProfileStatus()), 1)
    assert.equal(
      mockState.logs[1]?.message,
      `provisioning profile: ${expectedState}`,
    )
    assert.equal(mockState.downloadCalls.length, 0)
    assert.equal(mockState.browseCloses, 1)
  }

  // Non-validation error during inspection -> inspection-error
  resetMocks()
  mockState.inspectImpl = async () => {
    throw new Error('corrupt file I/O')
  }
  assert.equal(await withTeamEnv(() => runDeveloperIdProfileStatus()), 1)
  assert.equal(
    mockState.logs[1]?.message,
    'provisioning profile: inspection-error',
  )

  // Validation error without snapshot -> invalid-content
  resetMocks()
  mockState.inspectImpl = async () => {
    throw new DeveloperIdProfileValidationError('missing team')
  }
  assert.equal(await withTeamEnv(() => runDeveloperIdProfileStatus()), 1)
  assert.equal(
    mockState.logs[1]?.message,
    'provisioning profile: invalid-content',
  )

  // Validation error with snapshot -> invalid
  resetMocks()
  const snapshot: DeveloperIdProfileSnapshot = {
    sha256: 'badsha',
    uuid: 'bad-uuid',
  }
  mockState.inspectImpl = async () => {
    throw new DeveloperIdProfileValidationError('team mismatch', snapshot)
  }
  assert.equal(await withTeamEnv(() => runDeveloperIdProfileStatus()), 1)
  assert.equal(mockState.logs[1]?.message, 'provisioning profile: invalid')
})

test('runDeveloperIdProfileCreate handles refuse, reuse, and dry-run plans', async () => {
  // signed-out appIdState maps to unreadable -> refuse -> exit 1
  resetMocks()
  mockState.readAppIdStateImpl = async () => 'signed-out'
  assert.equal(
    await withTeamEnv(() =>
      runDeveloperIdProfileCreate({ drive: true, replace: false }),
    ),
    1,
  )
  assert.match(mockState.logs[0]?.message ?? '', /^\[refuse\]/)
  assert.equal(mockState.driveProfileCalls.length, 0)
  assert.equal(mockState.browseCloses, 1)

  // reuse -> exit 0 without driving
  resetMocks()
  assert.equal(
    await withTeamEnv(() =>
      runDeveloperIdProfileCreate({ drive: true, replace: false }),
    ),
    0,
  )
  assert.match(mockState.logs[0]?.message ?? '', /^\[reuse\]/)
  assert.equal(mockState.driveProfileCalls.length, 0)
  assert.equal(mockState.browseCloses, 1)

  // create dry-run -> exit 0 without driving
  resetMocks()
  mockState.readProfileListImpl = async () => 'absent'
  assert.equal(
    await withTeamEnv(() =>
      runDeveloperIdProfileCreate({ drive: false, replace: false }),
    ),
    0,
  )
  assert.match(mockState.logs[0]?.message ?? '', /^\[create\]/)
  assert.equal(mockState.driveProfileCalls.length, 0)
  assert.equal(mockState.browseCloses, 1)
})

test('runDeveloperIdProfileCreate drives registration, creation, reread, and export', async () => {
  resetMocks()
  let appIdReads = 0
  mockState.readAppIdStateImpl = async () => {
    appIdReads += 1
    return appIdReads === 1 ? 'absent' : 'ready'
  }
  mockState.readProfileListImpl = async () => 'absent'

  assert.equal(
    await withTeamEnv(() =>
      runDeveloperIdProfileCreate({ drive: true, replace: false }),
    ),
    0,
  )
  assert.equal(mockState.driveAppIdCalls.length, 1)
  assert.deepEqual(mockState.driveAppIdCalls[0], {
    bundleIdentifier: 'com.vowen.desktop',
    description: 'vowen-app',
  })
  assert.equal(mockState.driveProfileCalls.length, 1)
  assert.equal(mockState.downloadCalls.length, 1)
  assert.equal(mockState.exportSecretCalls.length, 1)
  assert.equal(
    mockState.exportSecretCalls[0]?.outputPath,
    path.join(
      PROFILE_RUN_DIR,
      'vowen-app-APPLE_DEVELOPER_ID_PROVISIONING_PROFILE.base64',
    ),
  )
  assert.equal(mockState.logs.at(-1)?.level, 'success')
  assert.equal(mockState.browseCloses, 1)
})

test('runDeveloperIdProfileCreate wraps post-registration App ID verification failure', async () => {
  resetMocks()
  mockState.readAppIdStateImpl = async () => 'absent'
  mockState.readProfileListImpl = async () => 'absent'

  await assert.rejects(
    () =>
      withTeamEnv(() =>
        runDeveloperIdProfileCreate({ drive: true, replace: false }),
      ),
    (error: unknown) =>
      error instanceof Error &&
      /Apple profile drive failed/.test(error.message) &&
      error.cause instanceof Error &&
      /App ID verification failed/.test(error.cause.message),
  )
  assert.equal(mockState.browseCloses, 1)
})

test('runDeveloperIdProfileCreate replacement verifies snapshot, deletes, and handles failures', async () => {
  const mismatchSnapshot: DeveloperIdProfileSnapshot = {
    sha256: 'old-sha256',
    uuid: 'old-uuid',
  }

  // Successful replacement flow
  resetMocks()
  let listCalls = 0
  let inspectCalls = 0
  mockState.readProfileListImpl = async () => {
    listCalls += 1
    return listCalls === 1 ? 'present' : 'absent'
  }
  mockState.inspectImpl = async () => {
    inspectCalls += 1
    if (inspectCalls <= 2) {
      throw new DeveloperIdProfileValidationError(
        'certificate mismatch',
        mismatchSnapshot,
      )
    }
    return makeInspectedProfile()
  }

  assert.equal(
    await withTeamEnv(() =>
      runDeveloperIdProfileCreate({ drive: true, replace: true }),
    ),
    0,
  )
  assert.deepEqual(mockState.deleteProfileCalls, ['vowen-app Developer ID'])
  assert.equal(mockState.driveProfileCalls.length, 1)
  assert.equal(mockState.exportSecretCalls.length, 1)
  assert.equal(mockState.browseCloses, 1)

  // Missing snapshot when planner returns replace
  resetMocks()
  mockState.readProfileListImpl = async () => 'absent'
  mockState.decidePlanImpl = () => ({ kind: 'replace', registerAppId: false })
  await assert.rejects(
    () =>
      withTeamEnv(() =>
        runDeveloperIdProfileCreate({ drive: true, replace: true }),
      ),
    (error: unknown) =>
      error instanceof Error &&
      /Apple profile drive failed/.test(error.message) &&
      error.cause instanceof Error &&
      /Saw no validated UUID and SHA-256 snapshot/.test(error.cause.message),
  )

  // Pre-delete reread failures
  const badPreDeleteCases: Array<{
    name: string
    secondInspect: () => Promise<InspectedDeveloperIdProfile>
  }> = [
    {
      name: 'becomes valid unexpectedly',
      secondInspect: async () => makeInspectedProfile(),
    },
    {
      name: 'throws non-validation error',
      secondInspect: async () => {
        throw new Error('io failure')
      },
    },
    {
      name: 'throws validation error without snapshot',
      secondInspect: async () => {
        throw new DeveloperIdProfileValidationError('no snapshot')
      },
    },
    {
      name: 'uuid changed',
      secondInspect: async () => {
        throw new DeveloperIdProfileValidationError('changed uuid', {
          sha256: mismatchSnapshot.sha256,
          uuid: 'different-uuid',
        })
      },
    },
    {
      name: 'sha256 changed',
      secondInspect: async () => {
        throw new DeveloperIdProfileValidationError('changed sha', {
          sha256: 'different-sha',
          uuid: mismatchSnapshot.uuid,
        })
      },
    },
  ]

  for (const testCase of badPreDeleteCases) {
    resetMocks()
    let calls = 0
    mockState.inspectImpl = async () => {
      calls += 1
      if (calls === 1) {
        throw new DeveloperIdProfileValidationError(
          'initial mismatch',
          mismatchSnapshot,
        )
      }
      return await testCase.secondInspect()
    }
    await assert.rejects(
      () =>
        withTeamEnv(() =>
          runDeveloperIdProfileCreate({ drive: true, replace: true }),
        ),
      (error: unknown) =>
        error instanceof Error &&
        /Apple profile drive failed/.test(error.message) &&
        error.cause instanceof Error &&
        /Profile replacement refused/.test(error.cause.message),
      testCase.name,
    )
    assert.equal(mockState.deleteProfileCalls.length, 0)
  }

  // Deletion reread does not confirm absence
  resetMocks()
  let checkCalls = 0
  mockState.readProfileListImpl = async () => 'present'
  mockState.inspectImpl = async () => {
    checkCalls += 1
    if (checkCalls <= 2) {
      throw new DeveloperIdProfileValidationError(
        'still mismatched',
        mismatchSnapshot,
      )
    }
    return makeInspectedProfile()
  }
  await assert.rejects(
    () =>
      withTeamEnv(() =>
        runDeveloperIdProfileCreate({ drive: true, replace: true }),
      ),
    (error: unknown) =>
      error instanceof Error &&
      /Apple profile drive failed/.test(error.message) &&
      error.cause instanceof Error &&
      /deletion reread did not confirm absence/.test(error.cause.message),
  )
})

test('main dispatches status, create, validate, and export-secret modes', async t => {
  const dir = mkdtempSync(path.join(realOs.tmpdir(), 'vowen-prof-offline-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const profilePath = path.join(dir, 'sample.provisionprofile')
  writeFileSync(profilePath, 'mock-profile-bytes')

  // status mode
  resetMocks()
  mockState.scriptArgs = ['status']
  await withTeamEnv(() => main())
  assert.equal(process.exitCode, 0)
  process.exitCode = undefined

  // create mode
  resetMocks()
  mockState.scriptArgs = ['create', '--drive']
  await withTeamEnv(() => main())
  assert.equal(process.exitCode, 0)
  process.exitCode = undefined
  assert.match(mockState.logs[0]?.message ?? '', /^\[reuse\]/)

  // validate missing file
  resetMocks()
  mockState.scriptArgs = [
    'validate',
    '--input',
    path.join(dir, 'missing.provisionprofile'),
  ]
  await assert.rejects(
    () => withTeamEnv(() => main()),
    /The provisioning profile input does not exist\./,
  )

  // validate existing file
  resetMocks()
  mockState.scriptArgs = ['validate', '--input', profilePath]
  await withTeamEnv(() => main())
  assert.equal(process.exitCode, 0)
  process.exitCode = undefined
  assert.equal(mockState.inspectCalls[0]?.inputPath, profilePath)
  assert.equal(mockState.exportSecretCalls.length, 0)

  // export-secret default output path
  resetMocks()
  mockState.scriptArgs = ['export-secret', '--input', profilePath]
  await withTeamEnv(() => main())
  assert.equal(process.exitCode, 0)
  process.exitCode = undefined
  assert.equal(
    mockState.exportSecretCalls[0]?.outputPath,
    path.join(
      TEMP_HOME,
      '.vowen',
      'apple-developer-id-runs',
      'profiles',
      'vowen-app-APPLE_DEVELOPER_ID_PROVISIONING_PROFILE.base64',
    ),
  )
  assert.equal(mockState.logs.at(-1)?.level, 'success')

  // export-secret custom output path
  resetMocks()
  const customOut = path.join(dir, 'custom.base64')
  mockState.scriptArgs = [
    'export-secret',
    '--input',
    profilePath,
    '--output',
    customOut,
  ]
  await withTeamEnv(() => main())
  assert.equal(process.exitCode, 0)
  process.exitCode = undefined
  assert.equal(mockState.exportSecretCalls[0]?.outputPath, customOut)
})

test('CLI entrypoint responds to --describe --json and executes main via runMain', t => {
  const dir = mkdtempSync(path.join(realOs.tmpdir(), 'vowen-prof-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const preloadPath = path.join(dir, 'preload.mjs')
  const sharedSource = `
export const logger = {
  log: m => console.log(m),
  warn: m => console.warn(m),
  error: m => console.error(m),
  fail: m => console.error(m),
  success: m => console.log(m),
}
export const rootPath = ${JSON.stringify(TEMP_ROOT)}
`
  const keychainSource = `
export async function findCodesigningIdentity() {
  return {
    hasValidIdentity: true,
    stdout: ${JSON.stringify(`  1) ${VALID_HASH} "${IDENTITY_LABEL}"\n`)},
  }
}
`
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const appleSignUrl = ${JSON.stringify(appleSignUrl)}
const sharedSource = ${JSON.stringify(sharedSource)}
const keychainSource = ${JSON.stringify(keychainSource)}
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cli-prof-shared') {
      return { format: 'module', shortCircuit: true, source: sharedSource }
    }
    if (url === 'mock:cli-prof-keychain') {
      return { format: 'module', shortCircuit: true, source: keychainSource }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../../vowen-schema.mts' &&
      context.parentURL?.endsWith('/developer-id-profile-config.mts')
    ) {
      return {
        shortCircuit: true,
        url: new URL('../../vowen/schema.mts', context.parentURL).href,
      }
    }
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/registry/apple/developer-id-profile.mts',
      )
    ) {
      if (specifier === '../../apple-sign.mts') {
        return { shortCircuit: true, url: appleSignUrl }
      }
      if (specifier === '../shared.mts') {
        return { shortCircuit: true, url: 'mock:cli-prof-shared' }
      }
      if (specifier === './keychain-csr.mts') {
        return { shortCircuit: true, url: 'mock:cli-prof-keychain' }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const scriptPath = fileURLToPath(
    new URL(
      '../../../../../.vowen/scripts/registry/apple/developer-id-profile.mts',
      import.meta.url,
    ),
  )

  const describeResult = spawnSync(
    process.execPath,
    ['--import', preloadPath, scriptPath, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  const parsed = JSON.parse(describeResult.stdout) as { description?: string }
  assert.match(parsed.description ?? '', /Developer ID provisioning profile/)

  const runResult = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      scriptPath,
      'validate',
      '--input',
      path.join(dir, 'does-not-exist.provisionprofile'),
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, APPLE_TEAM_ID: TEAM_ID },
    },
  )
  assert.equal(runResult.status, 1)
  assert.match(
    runResult.stderr,
    /The provisioning profile input does not exist\./,
  )
})
