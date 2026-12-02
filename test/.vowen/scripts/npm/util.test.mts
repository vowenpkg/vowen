import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const MOCK_KEY = Symbol.for('vowen.test.npmUtilMocks')

interface StagedEntryMock {
  name?: string | undefined
  version?: string | undefined
  stageId?: string | undefined
}

interface UtilMockState {
  scriptArgs: string[]
  logs: string[]
  assertGhAuthCalls: Array<{ fix: string; flow: string }>
  withGhScopesCalls: Array<{ flow: string; scopes: readonly string[] }>
  dispatchCalls: Array<{ dispatch: unknown; options: { dryRun: boolean } }>
  dispatchExitCode: number
  publishableNames: Set<string>
  stagedPackages: StagedEntryMock[]
  publishedMap: Map<string, boolean>
  publishContext: { taskName: string }
  approveCalls: unknown[]
  approveOutcome: { detail: string; status: string }
}

const mockState: UtilMockState = {
  scriptArgs: [],
  logs: [],
  assertGhAuthCalls: [],
  withGhScopesCalls: [],
  dispatchCalls: [],
  dispatchExitCode: 0,
  publishableNames: new Set(['@vowen/a', '@vowen/b']),
  stagedPackages: [],
  publishedMap: new Map(),
  publishContext: { taskName: 'npm:publish' },
  approveCalls: [],
  approveOutcome: { detail: 'Approved.', status: 'passed' },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const resolveUrl = (relativePath: string) =>
  pathToFileURL(fileURLToPath(new URL(relativePath, import.meta.url))).href

const UTIL_URL = resolveUrl('../../../../.vowen/scripts/npm/util.mts')
const SCRIPT_OUTPUT_URL = resolveUrl(
  '../../../../.vowen/scripts/process/script-output.mts',
)
const GH_AUTH_URL = resolveUrl(
  '../../../../.vowen/scripts/registry/gh-auth.mts',
)
const GH_SCOPE_URL = resolveUrl(
  '../../../../.vowen/scripts/registry/gh-scope-lease.mts',
)
const REMOTE_DISPATCH_URL = resolveUrl(
  '../../../../.vowen/scripts/registry/remote-dispatch.mts',
)
const NPM_REGISTRY_URL = resolveUrl(
  '../../../../.vowen/scripts/registry/npm/registry.mts',
)
const NPM_SHARED_URL = resolveUrl(
  '../../../../.vowen/scripts/registry/npm/shared.mts',
)
const NPM_WORKSPACE_URL = resolveUrl(
  '../../../../.vowen/scripts/registry/npm/workspace.mts',
)
const DISPATCH_CTX_URL = resolveUrl(
  '../../../../.vowen/scripts/registry/npm/publish-dispatch-context.mts',
)
const PROMOTE_URL = resolveUrl(
  '../../../../.vowen/scripts/release/pipeline/release-runners/promote.mts',
)
const PATHS_URL = resolveUrl('../../../../.vowen/scripts/paths.mts')

const MOCK_MODULES: Record<string, string> = {
  'mock:util-script-output': `
    const state = globalThis[Symbol.for('vowen.test.npmUtilMocks')]
    export function getScriptArgs() {
      return [...state.scriptArgs]
    }
    export function getScriptLogger() {
      return {
        log(message) {
          state.logs.push(message)
        },
      }
    }
  `,
  'mock:util-gh-auth': `
    const state = globalThis[Symbol.for('vowen.test.npmUtilMocks')]
    export const GH_LOGIN_FIX = 'gh auth login'
    export function assertGhAuth(options) {
      state.assertGhAuthCalls.push(options)
    }
  `,
  'mock:util-gh-scope': `
    const state = globalThis[Symbol.for('vowen.test.npmUtilMocks')]
    export const PUBLISH_GH_SCOPES = ['workflow']
    export async function withGhScopes(options, body) {
      state.withGhScopesCalls.push(options)
      return await body()
    }
  `,
  'mock:util-remote-dispatch': `
    const state = globalThis[Symbol.for('vowen.test.npmUtilMocks')]
    export async function runWorkflowDispatch(dispatch, options) {
      state.dispatchCalls.push({ dispatch, options })
      return state.dispatchExitCode
    }
  `,
  'mock:util-npm-registry': `
    const state = globalThis[Symbol.for('vowen.test.npmUtilMocks')]
    export async function isAlreadyPublished(name, version) {
      return state.publishedMap.get(name + '@' + version) ?? false
    }
  `,
  'mock:util-npm-shared': `
    const state = globalThis[Symbol.for('vowen.test.npmUtilMocks')]
    export async function listStagedPackages() {
      return state.stagedPackages
    }
  `,
  'mock:util-npm-workspace': `
    const state = globalThis[Symbol.for('vowen.test.npmUtilMocks')]
    export function workspacePublishableNames() {
      return state.publishableNames
    }
  `,
  'mock:util-dispatch-ctx': `
    const state = globalThis[Symbol.for('vowen.test.npmUtilMocks')]
    export async function resolveNpmDispatchPublishContext() {
      return state.publishContext
    }
  `,
  'mock:util-promote': `
    const state = globalThis[Symbol.for('vowen.test.npmUtilMocks')]
    export async function runApproveStep(config) {
      state.approveCalls.push(config)
      return state.approveOutcome
    }
  `,
  'mock:util-paths': `
    export const REPO_ROOT = '/mock/vowen/repo'
  `,
}

const URL_TO_MOCK: Record<string, string> = {
  [SCRIPT_OUTPUT_URL]: 'mock:util-script-output',
  [GH_AUTH_URL]: 'mock:util-gh-auth',
  [GH_SCOPE_URL]: 'mock:util-gh-scope',
  [REMOTE_DISPATCH_URL]: 'mock:util-remote-dispatch',
  [NPM_REGISTRY_URL]: 'mock:util-npm-registry',
  [NPM_SHARED_URL]: 'mock:util-npm-shared',
  [NPM_WORKSPACE_URL]: 'mock:util-npm-workspace',
  [DISPATCH_CTX_URL]: 'mock:util-dispatch-ctx',
  [PROMOTE_URL]: 'mock:util-promote',
  [PATHS_URL]: 'mock:util-paths',
}

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = MOCK_MODULES[url]
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === UTIL_URL) {
      const resolved = nextResolve(specifier, context)
      const mapped = URL_TO_MOCK[resolved.url]
      if (mapped !== undefined) {
        return { shortCircuit: true, url: mapped }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const {
  buildPublishDispatch,
  runNpmApprove,
  runNpmPublish,
  runNpmStaged,
  runPublishStatus,
  withPublishGhScope,
} = await import('../../../../.vowen/scripts/npm/util.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMockState() {
  mockState.scriptArgs = []
  mockState.logs = []
  mockState.assertGhAuthCalls = []
  mockState.withGhScopesCalls = []
  mockState.dispatchCalls = []
  mockState.dispatchExitCode = 0
  mockState.publishableNames = new Set(['@vowen/a', '@vowen/b'])
  mockState.stagedPackages = []
  mockState.publishedMap = new Map()
  mockState.publishContext = { taskName: 'npm:publish' }
  mockState.approveCalls = []
  mockState.approveOutcome = { detail: 'Approved.', status: 'passed' }
}

test('withPublishGhScope skips lease on dry-run and borrows scopes otherwise', async () => {
  resetMockState()

  const dryResult = await withPublishGhScope(
    { dryRun: true },
    async () => 'dry',
  )
  assert.equal(dryResult, 'dry')
  assert.deepEqual(mockState.logs, [
    '--dry-run: nothing is dispatched, so no gh scope is borrowed for this run.',
  ])
  assert.equal(mockState.withGhScopesCalls.length, 0)

  const liveResult = await withPublishGhScope(
    { dryRun: false },
    async () => 'live',
  )
  assert.equal(liveResult, 'live')
  assert.deepEqual(mockState.withGhScopesCalls, [
    { flow: 'publish:npm', scopes: ['workflow'] },
  ])
})

test('buildPublishDispatch validates target and candidate channel', () => {
  assert.deepEqual(
    buildPublishDispatch('latest', undefined, {
      mode: 'single',
      packageName: '@vowen/a',
      taskName: 'npm:publish',
    } as never),
    {
      workflow: 'publish-npm.yml',
      inputs: {
        'dist-tag': 'latest',
        'task-name': 'npm:publish',
      },
    },
  )

  assert.deepEqual(
    buildPublishDispatch('beta', '1.2.3-beta.1', {
      mode: 'single',
      packageName: '@vowen/a',
      taskName: 'npm:publish',
    } as never),
    {
      workflow: 'publish-npm.yml',
      inputs: {
        'dist-tag': 'beta',
        'release-as': '1.2.3-beta.1',
        'task-name': 'npm:publish',
      },
    },
  )

  assert.throws(
    () =>
      buildPublishDispatch('latest', 'major', {
        taskName: 'npm:publish',
      } as never),
    /Invalid release target\./,
  )

  assert.throws(
    () =>
      buildPublishDispatch('latest', '1.2.3-beta.1', {
        taskName: 'npm:publish',
      } as never),
    /Release candidate 1\.2\.3-beta\.1 cannot use dist-tag latest\./,
  )
})

test('runPublishStatus filters, validates, sorts, and prints staged packages', async () => {
  resetMockState()
  mockState.stagedPackages = [
    { name: undefined, version: '1.0.0', stageId: 'id-0' },
    { name: '@other/pkg', version: '1.0.0', stageId: 'id-1' },
    { name: '@vowen/b', version: '2.0.0', stageId: 'id-b' },
    { name: '@vowen/a', version: '1.0.0', stageId: 'id-a' },
  ]
  mockState.publishedMap.set('@vowen/a@1.0.0', true)
  mockState.publishedMap.set('@vowen/b@2.0.0', true)

  await runPublishStatus()
  assert.deepEqual(mockState.logs, [
    'No eligible staged packages for this repository.',
  ])

  resetMockState()
  mockState.stagedPackages = [
    { name: '@vowen/b', version: '2.0.0', stageId: 'id-b' },
    { name: '@vowen/a', version: '1.0.0', stageId: 'id-a' },
    { name: '@vowen/a', version: '1.1.0', stageId: 'id-a2' },
  ]
  mockState.publishedMap.set('@vowen/a@1.1.0', true)

  await runPublishStatus()
  assert.deepEqual(mockState.logs, [
    'Eligible staged packages:',
    '  @vowen/a@1.0.0 (id: id-a)',
    '  @vowen/b@2.0.0 (id: id-b)',
  ])

  resetMockState()
  mockState.stagedPackages = [{ name: '@vowen/a', version: '', stageId: 'id' }]
  await assert.rejects(
    () => runPublishStatus(),
    /Cannot list eligible staged packages\./,
  )
})

test('runNpmApprove validates source binding flags, runs approve step, and sets exitCode on blocked/failed', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  for (const args of [
    ['--source-sha', 'a'.repeat(40)],
    ['--publish-run-id', '42'],
    ['--source-sha', 'short', '--publish-run-id', '42'],
    ['--source-sha', 'a'.repeat(40), '--publish-run-id', '0'],
    [
      '--source-sha',
      'a'.repeat(40),
      '--publish-run-id',
      '99999999999999999999',
    ],
  ]) {
    resetMockState()
    mockState.scriptArgs = args
    await assert.rejects(() => runNpmApprove(), /Invalid npm approval source\./)
  }

  resetMockState()
  process.exitCode = 0
  mockState.approveOutcome = { detail: 'All good.', status: 'passed' }
  await runNpmApprove()
  assert.deepEqual(mockState.approveCalls, [
    {
      cwd: '/mock/vowen/repo',
      dryRun: false,
      sourceBinding: undefined,
      yes: true,
      verifyLocalVersion: false,
    },
  ])
  assert.deepEqual(mockState.logs, ['All good.'])
  assert.equal(process.exitCode, 0)

  resetMockState()
  process.exitCode = 0
  const sha = 'a'.repeat(40)
  mockState.scriptArgs = [
    '--dry-run',
    '--source-sha',
    sha,
    '--publish-run-id',
    '123',
  ]
  mockState.approveOutcome = { detail: 'Blocked by scan.', status: 'blocked' }
  await runNpmApprove()
  assert.deepEqual(mockState.approveCalls, [
    {
      cwd: '/mock/vowen/repo',
      dryRun: true,
      sourceBinding: { sourceSha: sha, publishRunId: 123 },
      yes: true,
      verifyLocalVersion: false,
    },
  ])
  assert.equal(process.exitCode, 1)

  resetMockState()
  process.exitCode = 0
  mockState.approveOutcome = { detail: 'Failed promote.', status: 'failed' }
  await runNpmApprove()
  assert.equal(process.exitCode, 1)
})

test('runNpmPublish dispatches workflow in dry-run and live modes', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  resetMockState()
  process.exitCode = 0
  mockState.scriptArgs = ['--dry-run', '--release-as', 'patch']
  mockState.dispatchExitCode = 0
  await runNpmPublish()
  assert.equal(mockState.assertGhAuthCalls.length, 0)
  assert.equal(mockState.withGhScopesCalls.length, 0)
  assert.deepEqual(mockState.dispatchCalls, [
    {
      dispatch: {
        workflow: 'publish-npm.yml',
        inputs: {
          'dist-tag': 'latest',
          'release-as': 'patch',
          'task-name': 'npm:publish',
        },
      },
      options: { dryRun: true },
    },
  ])
  assert.equal(process.exitCode, 0)

  resetMockState()
  process.exitCode = 0
  mockState.scriptArgs = ['--tag', 'next', '--release-as', '1.2.3-rc.1']
  mockState.dispatchExitCode = 2
  await runNpmPublish()
  assert.deepEqual(mockState.assertGhAuthCalls, [
    { fix: 'gh auth login', flow: 'publish:npm' },
  ])
  assert.deepEqual(mockState.withGhScopesCalls, [
    { flow: 'publish:npm', scopes: ['workflow'] },
  ])
  assert.deepEqual(mockState.dispatchCalls, [
    {
      dispatch: {
        workflow: 'publish-npm.yml',
        inputs: {
          'dist-tag': 'next',
          'release-as': '1.2.3-rc.1',
          'task-name': 'npm:publish',
        },
      },
      options: { dryRun: false },
    },
  ])
  assert.equal(process.exitCode, 2)
})

test('runNpmStaged rejects unexpected args and delegates to runPublishStatus', async () => {
  resetMockState()
  mockState.scriptArgs = ['unexpected']
  await assert.rejects(() => runNpmStaged())

  resetMockState()
  mockState.scriptArgs = []
  await runNpmStaged()
  assert.deepEqual(mockState.logs, [
    'No eligible staged packages for this repository.',
  ])
})
