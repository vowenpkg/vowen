import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { StageOutcome } from '../../../../../.vowen/scripts/release/pipeline/deps.mts'
import type * as RunModule from '../../../../../.vowen/scripts/release/pipeline/run.mts'
import type { CliOptions } from '../../../../../.vowen/scripts/release/pipeline/run.mts'
import type { RunStageId } from '../../../../../.vowen/scripts/release/pipeline/stages.mts'
import type { ScriptMeta } from '../../../../../.vowen/scripts/process/main/run.mts'
import type { VerifyAgainstRegistryResult } from '../../../../../.vowen/scripts/release/pipeline/release-runners/verify.mts'

const SHA_1 = '1'.repeat(40)
const SHA_2 = '2'.repeat(40)
const SHA_3 = '3'.repeat(40)

interface LogEntry {
  level: 'fail' | 'log' | 'success' | 'warn'
  message: string
}

interface MockState {
  approveOutcome: StageOutcome
  bumpOutcome: StageOutcome
  channels: string[]
  ciOutcomes: StageOutcome[]
  coverOutcome: StageOutcome
  exportsOutcome: StageOutcome
  filesOutcome: StageOutcome
  gateCalls: Array<{ args: unknown[]; fn: string }>
  headShas: string[]
  isMain: boolean
  isMainCalls: string[]
  logs: LogEntry[]
  pkg: { name: string; version: string }
  preflightOutcome: StageOutcome
  releaseCalls: Array<Record<string, unknown>>
  releaseOutcome: StageOutcome
  repoRoot: string
  runCaptureCalls: Array<{ args: string[]; cmd: string; cwd: string }>
  runMainCalls: Array<{ main: () => Promise<void>; meta: ScriptMeta }>
  scriptArgs: string[]
  stagePublishOutcome: StageOutcome
  verifyAgainstRegistryResult: VerifyAgainstRegistryResult
  verifyOutcome: StageOutcome
}

const MOCK_KEY = Symbol.for('vowen.test.releasePipelineRunMocks')

const mockState: MockState = {
  approveOutcome: { detail: 'approved', status: 'passed' },
  bumpOutcome: { detail: 'bumped', headSha: SHA_2, status: 'passed' },
  channels: ['github-releases'],
  ciOutcomes: [{ detail: 'ci green', headSha: SHA_1, status: 'passed' }],
  coverOutcome: { detail: 'cover green', status: 'passed' },
  exportsOutcome: { detail: 'exports green', status: 'passed' },
  filesOutcome: { detail: 'files green', status: 'passed' },
  gateCalls: [],
  headShas: [SHA_1],
  isMain: true,
  isMainCalls: [],
  logs: [],
  pkg: { name: '@vowen/sample', version: '1.0.0' },
  preflightOutcome: { detail: 'preflight green', status: 'passed' },
  releaseCalls: [],
  releaseOutcome: { detail: 'released', status: 'passed' },
  repoRoot: os.tmpdir(),
  runCaptureCalls: [],
  runMainCalls: [],
  scriptArgs: [],
  stagePublishOutcome: {
    detail: 'staged',
    stagedSha: SHA_3,
    status: 'passed',
  },
  verifyAgainstRegistryResult: {
    detail: 'not on registry',
    status: 'not-live',
  },
  verifyOutcome: { detail: 'verified', stageId: 'stg-1', status: 'passed' },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const TARGET_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/release/pipeline/run.mts',
    import.meta.url,
  ),
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href

const MOCK_URLS = {
  channels: 'mock:release-pipeline-channels?run-test=1',
  deps: 'mock:release-pipeline-deps?run-test=1',
  gateRunners: 'mock:release-pipeline-gate-runners?run-test=1',
  isMain: 'mock:release-pipeline-is-main?run-test=1',
  paths: 'mock:release-pipeline-paths?run-test=1',
  registryShared: 'mock:release-pipeline-registry-shared?run-test=1',
  releaseRunners: 'mock:release-pipeline-release-runners?run-test=1',
  runMain: 'mock:release-pipeline-run-main?run-test=1',
  scriptOutput: 'mock:release-pipeline-script-output?run-test=1',
} as const

const MOCK_SOURCES = new Map<string, string>([
  [
    MOCK_URLS.scriptOutput,
    `
const s = globalThis[Symbol.for('vowen.test.releasePipelineRunMocks')]
export function getScriptArgs() {
  return [...s.scriptArgs]
}
export function getScriptLogger() {
  return {
    fail(message) { s.logs.push({ level: 'fail', message }) },
    log(message) { s.logs.push({ level: 'log', message }) },
    success(message) { s.logs.push({ level: 'success', message }) },
    warn(message) { s.logs.push({ level: 'warn', message }) },
  }
}
`,
  ],
  [
    MOCK_URLS.paths,
    `
const s = globalThis[Symbol.for('vowen.test.releasePipelineRunMocks')]
export let REPO_ROOT = s.repoRoot
export function __setRepoRoot(next) {
  REPO_ROOT = next
  s.repoRoot = next
}
`,
  ],
  [
    MOCK_URLS.channels,
    `
const s = globalThis[Symbol.for('vowen.test.releasePipelineRunMocks')]
export function readDeclaredPublishChannels() {
  return [...s.channels]
}
`,
  ],
  [
    MOCK_URLS.registryShared,
    `
const s = globalThis[Symbol.for('vowen.test.releasePipelineRunMocks')]
export async function runCapture(cmd, args, cwd) {
  s.runCaptureCalls.push({ args: [...args], cmd, cwd })
  const next = s.headShas.length > 1 ? s.headShas.shift() : s.headShas[0]
  return { code: 0, stdout: next + '\\n', stderr: '' }
}
`,
  ],
  [
    MOCK_URLS.gateRunners,
    `
const s = globalThis[Symbol.for('vowen.test.releasePipelineRunMocks')]
export async function runPreflight(...args) {
  s.gateCalls.push({ fn: 'runPreflight', args })
  return s.preflightOutcome
}
export async function runCoverGate(...args) {
  s.gateCalls.push({ fn: 'runCoverGate', args })
  return s.coverOutcome
}
export async function runExportsGate(...args) {
  s.gateCalls.push({ fn: 'runExportsGate', args })
  return s.exportsOutcome
}
export async function runFilesGate(...args) {
  s.gateCalls.push({ fn: 'runFilesGate', args })
  return s.filesOutcome
}
export async function runCiGate(...args) {
  s.gateCalls.push({ fn: 'runCiGate', args })
  return s.ciOutcomes.length > 1 ? s.ciOutcomes.shift() : s.ciOutcomes[0]
}
`,
  ],
  [
    MOCK_URLS.releaseRunners,
    `
const s = globalThis[Symbol.for('vowen.test.releasePipelineRunMocks')]
export async function runApproveStep(...args) {
  s.gateCalls.push({ fn: 'runApproveStep', args })
  return s.approveOutcome
}
export async function runBumpStage(...args) {
  s.gateCalls.push({ fn: 'runBumpStage', args })
  return s.bumpOutcome
}
export async function runReleaseStage(cfg) {
  s.releaseCalls.push(cfg)
  return s.releaseOutcome
}
export async function runStagePublish(...args) {
  s.gateCalls.push({ fn: 'runStagePublish', args })
  return s.stagePublishOutcome
}
export async function runVerifyStage(...args) {
  s.gateCalls.push({ fn: 'runVerifyStage', args })
  return s.verifyOutcome
}
export async function verifyAgainstRegistry(...args) {
  s.gateCalls.push({ fn: 'verifyAgainstRegistry', args })
  return s.verifyAgainstRegistryResult
}
`,
  ],
  [
    MOCK_URLS.deps,
    `
const s = globalThis[Symbol.for('vowen.test.releasePipelineRunMocks')]
export function readPkg() {
  return { ...s.pkg }
}
`,
  ],
  [
    MOCK_URLS.isMain,
    `
const s = globalThis[Symbol.for('vowen.test.releasePipelineRunMocks')]
export function isMainModule(url) {
  s.isMainCalls.push(url)
  return s.isMain
}
`,
  ],
  [
    MOCK_URLS.runMain,
    `
const s = globalThis[Symbol.for('vowen.test.releasePipelineRunMocks')]
export function runMain(main, meta) {
  s.runMainCalls.push({ main, meta })
}
`,
  ],
])

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = MOCK_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: MOCK_URLS.scriptOutput }
      }
      if (specifier === '../../paths.mts') {
        return { shortCircuit: true, url: MOCK_URLS.paths }
      }
      if (specifier === '../channels.mts') {
        return { shortCircuit: true, url: MOCK_URLS.channels }
      }
      if (specifier === '../../registry/shared.mts') {
        return { shortCircuit: true, url: MOCK_URLS.registryShared }
      }
      if (specifier === './gate-runners.mts') {
        return { shortCircuit: true, url: MOCK_URLS.gateRunners }
      }
      if (
        specifier === './release-runners/promote.mts' ||
        specifier === './release-runners/staging.mts' ||
        specifier === './release-runners/verify.mts'
      ) {
        return { shortCircuit: true, url: MOCK_URLS.releaseRunners }
      }
      if (specifier === './deps.mts') {
        return { shortCircuit: true, url: MOCK_URLS.deps }
      }
      if (specifier === '../../process/is-main-module.mts') {
        return { shortCircuit: true, url: MOCK_URLS.isMain }
      }
      if (specifier === '../../process/main/run.mts') {
        return { shortCircuit: true, url: MOCK_URLS.runMain }
      }
    }
    return nextResolve(specifier, context)
  },
})

const runMod = (await import(TARGET_URL)) as typeof RunModule
const pathsMock = (await import(MOCK_URLS.paths)) as {
  __setRepoRoot: (next: string) => void
}
const {
  loadState,
  newState,
  recordReceipt,
  saveState,
  statePath,
  withTargetVersion,
} = await import('../../../../../.vowen/scripts/release/pipeline/state.mts')

test.after(() => {
  hooks.deregister()
})

function setupTestRoot(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pipeline-run-'))
  const prevExitCode = process.exitCode
  pathsMock.__setRepoRoot(dir)
  mockState.approveOutcome = { detail: 'approved', status: 'passed' }
  mockState.bumpOutcome = { detail: 'bumped', headSha: SHA_2, status: 'passed' }
  mockState.channels = ['github-releases']
  mockState.ciOutcomes = [
    { detail: 'ci green', headSha: SHA_1, status: 'passed' },
  ]
  mockState.coverOutcome = { detail: 'cover green', status: 'passed' }
  mockState.exportsOutcome = { detail: 'exports green', status: 'passed' }
  mockState.filesOutcome = { detail: 'files green', status: 'passed' }
  mockState.gateCalls = []
  mockState.headShas = [SHA_1]
  mockState.logs = []
  mockState.pkg = { name: '@vowen/sample', version: '1.0.0' }
  mockState.preflightOutcome = { detail: 'preflight green', status: 'passed' }
  mockState.releaseCalls = []
  mockState.releaseOutcome = { detail: 'released', status: 'passed' }
  mockState.runCaptureCalls = []
  mockState.scriptArgs = []
  mockState.stagePublishOutcome = {
    detail: 'staged',
    stagedSha: SHA_3,
    status: 'passed',
  }
  mockState.verifyAgainstRegistryResult = {
    detail: 'not on registry',
    status: 'not-live',
  }
  mockState.verifyOutcome = {
    detail: 'verified',
    stageId: 'stg-1',
    status: 'passed',
  }
  process.exitCode = undefined

  t.after(() => {
    process.exitCode = prevExitCode
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

function makeCli(overrides?: Partial<CliOptions>): CliOptions {
  return {
    approve: false,
    distTag: 'latest',
    dryRun: false,
    localPublish: false,
    namedVersion: undefined,
    yes: false,
    ...overrides,
  }
}

test('entrypoint registers main with runMain when isMainModule is true', () => {
  assert.equal(mockState.isMainCalls.includes(TARGET_URL), true)
  assert.equal(mockState.runMainCalls.length, 1)
  assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
  assert.match(mockState.runMainCalls[0]?.meta.help ?? '', /--version X\.Y\.Z/)
})

test('headSha uses repoRoot override or REPO_ROOT default and trims output', async t => {
  const dir = setupTestRoot(t)
  assert.equal(await runMod.headSha(), SHA_1)
  assert.equal(await runMod.headSha({ repoRoot: '/tmp/custom-root' }), SHA_1)
  assert.deepEqual(mockState.runCaptureCalls, [
    { args: ['rev-parse', 'HEAD'], cmd: 'git', cwd: dir },
    { args: ['rev-parse', 'HEAD'], cmd: 'git', cwd: '/tmp/custom-root' },
  ])
})

test('persistOutcome saves receipt to state file and logs fail or success', t => {
  const dir = setupTestRoot(t)
  const initial = newState('@vowen/sample', '2026-11-29T00:00:00.000Z')

  const afterPass = runMod.persistOutcome(
    initial,
    'preflight',
    { detail: 'ok', status: 'passed' },
    { dryRun: false, key: SHA_1, ms: 12 },
  )
  assert.equal(afterPass.stages['preflight']?.status, 'passed')
  assert.equal(mockState.logs.at(-1)?.level, 'success')
  assert.equal(existsSync(statePath(dir)), true)

  const afterFail = runMod.persistOutcome(
    afterPass,
    'exports',
    { detail: 'bad', status: 'failed' },
    { dryRun: true, key: SHA_1 },
  )
  assert.equal(afterFail.stages['exports']?.status, 'failed')
  assert.equal(mockState.logs.at(-1)?.level, 'fail')

  const afterBlock = runMod.persistOutcome(
    afterFail,
    'verify',
    { detail: 'no auth', status: 'blocked' },
    { dryRun: false, key: '1.0.1' },
  )
  assert.equal(afterBlock.stages['verify']?.status, 'blocked')
  assert.equal(mockState.logs.at(-1)?.level, 'fail')
})

test('runStage dispatches every RunStageId and handles bump+CI and unknown stage', async t => {
  const dir = setupTestRoot(t)
  const cli = makeCli({ localPublish: true })
  let state = withTargetVersion(
    newState('@vowen/sample', '2026-11-29T00:00:00.000Z'),
    '1.2.3',
  )
  state = recordReceipt(state, 'approve', {
    at: '2026-11-29T00:00:00.000Z',
    detail: 'ok',
    dryRun: false,
    key: '1.2.3',
    status: 'passed',
  })
  state = recordReceipt(state, 'verify', {
    at: '2026-11-29T00:00:00.000Z',
    detail: 'ok',
    dryRun: false,
    key: '1.2.3',
    stageId: 'stg-9',
    status: 'passed',
  })
  state = recordReceipt(state, 'stage-publish', {
    at: '2026-11-29T00:00:00.000Z',
    detail: 'ok',
    dryRun: false,
    key: '1.2.3',
    stagedSha: SHA_3,
    status: 'passed',
  })

  assert.equal(
    (await runMod.runStage('preflight', state, cli)).status,
    'passed',
  )
  assert.equal((await runMod.runStage('cover', state, cli)).status, 'passed')
  assert.equal((await runMod.runStage('exports', state, cli)).status, 'passed')
  assert.equal((await runMod.runStage('files', state, cli)).status, 'passed')
  assert.equal((await runMod.runStage('ci', state, cli)).status, 'passed')
  assert.equal(
    (await runMod.runStage('stage-publish', state, cli)).status,
    'passed',
  )
  assert.equal((await runMod.runStage('verify', state, cli)).status, 'passed')
  assert.equal((await runMod.runStage('release', state, cli)).status, 'passed')
  assert.equal(mockState.releaseCalls[0]?.['stagedSha'], SHA_3)
  assert.equal(mockState.releaseCalls[0]?.['stageId'], 'stg-9')
  assert.equal(mockState.releaseCalls[0]?.['cwd'], dir)

  // bump + final CI when dryRun is false and bump passes
  mockState.bumpOutcome = { detail: 'bumped', headSha: SHA_2, status: 'passed' }
  mockState.ciOutcomes = [
    { detail: 'final ci green', headSha: SHA_2, status: 'passed' },
  ]
  const bumpAndCi = await runMod.runStage('bump', state, cli)
  assert.deepEqual(bumpAndCi, {
    detail: 'bumped; final ci green',
    headSha: SHA_2,
    status: 'passed',
  })

  // bump without final CI on dryRun
  const bumpDry = await runMod.runStage(
    'bump',
    state,
    makeCli({ dryRun: true }),
  )
  assert.equal(bumpDry.detail, 'bumped')

  // bump failure skips final CI
  mockState.bumpOutcome = { detail: 'bump failed', status: 'failed' }
  const bumpFail = await runMod.runStage('bump', state, cli)
  assert.equal(bumpFail.status, 'failed')

  // unknown stage hits default branch, and empty targetVersion falls back to ''
  const unknown = await runMod.runStage(
    'nonexistent-stage' as unknown as RunStageId,
    newState('@vowen/sample', '2026-11-29T00:00:00.000Z'),
    cli,
  )
  assert.deepEqual(unknown, {
    detail: 'no runner for stage nonexistent-stage',
    status: 'failed',
  })
})

test('runPipeline stops at bump-stop, handles ci head movement, resumes, and fails cleanly', async t => {
  const dir = setupTestRoot(t)
  const initial = newState('@vowen/sample', '2026-11-29T00:00:00.000Z')

  // 1. Readiness run without targetVersion: ci moves HEAD from SHA_1 to SHA_2,
  // restamping earlier tree receipts and stopping at bump-stop.
  mockState.headShas = [SHA_1, SHA_2]
  await runMod.runPipeline(initial, makeCli())
  assert.equal(process.exitCode, undefined)
  const savedAfterStop = loadState(statePath(dir))
  assert.equal(savedAfterStop?.stages['preflight']?.key, SHA_2)
  assert.equal(savedAfterStop?.stages['ci']?.key, SHA_2)
  assert.equal(savedAfterStop?.stages['bump-stop']?.status, 'deferred')
  assert.equal(
    mockState.logs.some(
      l => l.level === 'log' && l.message.includes('HARD STOP'),
    ),
    true,
  )

  // 2. Resume with targetVersion set: satisfied readiness stages are logged and
  // only bump runs (with HEAD unchanged at SHA_2).
  mockState.logs = []
  mockState.headShas = [SHA_2]
  mockState.ciOutcomes = [
    { detail: 'final ci green', headSha: SHA_2, status: 'passed' },
  ]
  const withVersion = withTargetVersion(savedAfterStop!, '1.2.3')
  await runMod.runPipeline(withVersion, makeCli())
  assert.equal(process.exitCode, undefined)
  assert.equal(
    mockState.logs.some(l => l.message.includes('Resuming: preflight')),
    true,
  )
  assert.equal(
    mockState.logs.some(l => l.message.includes('Run complete. Receipts:')),
    true,
  )

  // 3. Stage failure stops the pipeline and sets exitCode = 1.
  mockState.logs = []
  mockState.headShas = [SHA_1]
  mockState.exportsOutcome = { detail: 'missing export', status: 'failed' }
  await runMod.runPipeline(
    newState('@vowen/sample', '2026-11-29T00:00:00.000Z'),
    makeCli(),
  )
  assert.equal(process.exitCode, 1)
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'fail' && l.message.includes('Pipeline stopped at exports'),
    ),
    true,
  )
})

test('ensureVerifyReceipt handles current receipt, registry-truth reconcile, mismatch, and not-live', async t => {
  const dir = setupTestRoot(t)
  const base = withTargetVersion(
    newState('@vowen/sample', '2026-11-29T00:00:00.000Z'),
    '2.0.0',
  )

  // 1. Current passed verify receipt returns immediately without probing registry.
  const withCurrentVerify = recordReceipt(base, 'verify', {
    at: '2026-11-29T00:00:00.000Z',
    detail: 'verified',
    dryRun: false,
    key: '2.0.0',
    status: 'passed',
  })
  const currentRes = await runMod.ensureVerifyReceipt({
    cwd: dir,
    deps: undefined,
    dryRun: false,
    persist: runMod.persistOutcome,
    state: withCurrentVerify,
    targetVersion: '2.0.0',
  })
  assert.equal(currentRes.kind, 'current')
  assert.equal(mockState.gateCalls.length, 0)

  // 2. Registry match reconciles verify + approve receipts and stashes checksums.
  const checksums = {
    sha1: 'deadbeef',
    sha512: 'sha512b64',
    tarballName: 'vowen-sample-2.0.0.tgz',
    version: '2.0.0',
  }
  mockState.verifyAgainstRegistryResult = {
    detail: 'exact dist match',
    releaseChecksums: checksums,
    status: 'match',
  }
  const matchRes = await runMod.ensureVerifyReceipt({
    cwd: dir,
    deps: undefined,
    dryRun: false,
    persist: runMod.persistOutcome,
    state: base,
    targetVersion: '2.0.0',
  })
  assert.equal(matchRes.kind, 'current')
  if (matchRes.kind === 'current') {
    assert.deepEqual(matchRes.state.releaseChecksums, checksums)
    assert.equal(matchRes.state.stages['verify']?.status, 'passed')
    assert.equal(matchRes.state.stages['approve']?.status, 'passed')
  }

  // 3. Registry mismatch refuses with stale dry-run verify receipt detail.
  const withDryVerify = recordReceipt(base, 'verify', {
    at: '2026-11-29T00:00:00.000Z',
    detail: 'dry',
    dryRun: true,
    key: '2.0.0',
    status: 'passed',
  })
  mockState.verifyAgainstRegistryResult = {
    detail: 'shasum mismatch',
    status: 'mismatch',
  }
  const mismatchRes = await runMod.ensureVerifyReceipt({
    cwd: dir,
    deps: undefined,
    dryRun: false,
    persist: runMod.persistOutcome,
    state: withDryVerify,
    targetVersion: '2.0.0',
  })
  assert.equal(mismatchRes.kind, 'refused')

  // 4. Not-live refuses with truth detail, and empty targetVersion refuses without probing.
  mockState.verifyAgainstRegistryResult = {
    detail: '404',
    status: 'not-live',
  }
  const notLiveRes = await runMod.ensureVerifyReceipt({
    cwd: dir,
    deps: undefined,
    dryRun: false,
    persist: runMod.persistOutcome,
    state: base,
    targetVersion: '2.0.0',
  })
  assert.equal(notLiveRes.kind, 'refused')

  const emptyTargetRes = await runMod.ensureVerifyReceipt({
    cwd: dir,
    deps: undefined,
    dryRun: false,
    persist: runMod.persistOutcome,
    state: newState('@vowen/sample', '2026-11-29T00:00:00.000Z'),
    targetVersion: '',
  })
  assert.equal(emptyTargetRes.kind, 'refused')
})

test('runApproveMode handles verify refusal, already-approved reconciliation, approve pass, and approve failure', async t => {
  const dir = setupTestRoot(t)
  const cli = makeCli({ yes: true })

  // 1. Verify gate refused -> exitCode = 1.
  await runMod.runApproveMode(
    newState('@vowen/sample', '2026-11-29T00:00:00.000Z'),
    cli,
  )
  assert.equal(process.exitCode, 1)

  // 2. Reconciled approve receipt -> already satisfied without calling runApproveStep.
  process.exitCode = undefined
  mockState.logs = []
  mockState.verifyAgainstRegistryResult = {
    detail: 'matched',
    releaseChecksums: {
      sha1: 'abc',
      sha512: 'def',
      tarballName: 'vowen-sample-1.1.0.tgz',
      version: '1.1.0',
    },
    status: 'match',
  }
  await runMod.runApproveMode(
    withTargetVersion(
      newState('@vowen/sample', '2026-11-29T00:00:00.000Z'),
      '1.1.0',
    ),
    cli,
  )
  assert.equal(process.exitCode, undefined)
  assert.equal(
    mockState.logs.some(l =>
      l.message.includes('approve already satisfied by a current receipt.'),
    ),
    true,
  )

  // 3. Passing verify receipt + passing runApproveStep.
  mockState.gateCalls = []
  const verifiedState = recordReceipt(
    withTargetVersion(
      newState('@vowen/sample', '2026-11-29T00:00:00.000Z'),
      '1.1.0',
    ),
    'verify',
    {
      at: '2026-11-29T00:00:00.000Z',
      detail: 'verified',
      dryRun: false,
      key: '1.1.0',
      status: 'passed',
    },
  )
  await runMod.runApproveMode(verifiedState, cli, {
    deps: undefined,
    persist: runMod.persistOutcome,
    repoRoot: dir,
  })
  assert.equal(process.exitCode, undefined)
  assert.equal(loadState(statePath(dir))?.stages['approve']?.status, 'passed')

  // 4. Failing runApproveStep sets exitCode = 1.
  mockState.approveOutcome = { detail: 'otp failed', status: 'failed' }
  await runMod.runApproveMode(verifiedState, cli)
  assert.equal(process.exitCode, 1)
})

test('hintedTargetVersion extracts X.Y.Z only from prerelease versions', () => {
  assert.equal(runMod.hintedTargetVersion('7.0.0-pre.0'), '7.0.0')
  assert.equal(runMod.hintedTargetVersion('1.2.3-alpha.1'), '1.2.3')
  assert.equal(runMod.hintedTargetVersion('7.0.0'), undefined)
  assert.equal(runMod.hintedTargetVersion('not-a-semver'), undefined)
})

test('main handles --reset, --status, channel guard, package drift, --version validation, rename warning, and prerelease hint', async t => {
  const invokeMain = async () => {
    const entry = mockState.runMainCalls[0]
    assert.ok(entry)
    await entry.main()
  }

  // 1. --reset removes state file and logs success.
  const dir = setupTestRoot(t)
  saveState(
    statePath(dir),
    newState('@vowen/sample', '2026-11-29T00:00:00.000Z'),
  )
  mockState.scriptArgs = ['--reset']
  await invokeMain()
  assert.equal(existsSync(statePath(dir)), false)
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'success' && l.message.includes('Pipeline state cleared'),
    ),
    true,
  )

  // 2. Package drift resets stale state and --status logs table.
  setupTestRoot(t)
  const dir2 = mockState.repoRoot
  saveState(
    statePath(dir2),
    newState('@vowen/different', '2026-11-29T00:00:00.000Z'),
  )
  mockState.scriptArgs = ['--status']
  await invokeMain()
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'warn' &&
        l.message.includes(
          'State file is for @vowen/different, not @vowen/sample',
        ),
    ),
    true,
  )
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'log' &&
        l.message.includes('Release pipeline for @vowen/sample'),
    ),
    true,
  )

  // 3. npm-registry channel throws explicit guard error.
  setupTestRoot(t)
  mockState.channels = ['npm-registry']
  mockState.scriptArgs = []
  await assert.rejects(
    () => invokeMain(),
    /npm release preparation belongs to CI/,
  )

  // 4. Invalid --version sets exitCode = 1.
  setupTestRoot(t)
  mockState.scriptArgs = ['--version', '1.2.3-rc.1']
  await invokeMain()
  assert.equal(process.exitCode, 1)
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('--version must be a plain X.Y.Z'),
    ),
    true,
  )

  // 5. Renaming an existing targetVersion warns and executes pipeline with --dry-run.
  setupTestRoot(t)
  const dir5 = mockState.repoRoot
  saveState(
    statePath(dir5),
    withTargetVersion(
      newState('@vowen/sample', '2026-11-29T00:00:00.000Z'),
      '1.0.0',
    ),
  )
  mockState.scriptArgs = ['--version', '1.1.0', '--dry-run']
  await invokeMain()
  assert.equal(process.exitCode, undefined)
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'warn' &&
        l.message.includes('Target version renamed: 1.0.0 → 1.1.0.'),
    ),
    true,
  )
  assert.equal(loadState(statePath(dir5))?.targetVersion, '1.1.0')
  assert.equal(
    loadState(statePath(dir5))?.stages['bump-stop']?.detail,
    'version 1.1.0 named by the user',
  )

  // 6. Prerelease package.json version supplies hinted targetVersion automatically.
  setupTestRoot(t)
  const dir6 = mockState.repoRoot
  mockState.pkg = { name: '@vowen/sample', version: '3.0.0-pre.0' }
  mockState.scriptArgs = ['--dry-run']
  await invokeMain()
  assert.equal(process.exitCode, undefined)
  assert.equal(loadState(statePath(dir6))?.targetVersion, '3.0.0')
  assert.equal(
    loadState(statePath(dir6))?.stages['bump-stop']?.detail,
    'version 3.0.0 taken from the committed 3.0.0-pre.0 hint',
  )
})
