import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { hashBuffer } from '../../../../../.vowen/scripts/lib/verify-release-hashes.mts'
import type { NpmUploadResult } from '../../../../../.vowen/scripts/registry/npm/publish-command.mts'
import type * as StagedModule from '../../../../../.vowen/scripts/registry/npm/staged.mts'
import type { NpmWorkspaceLayout } from '../../../../../.vowen/scripts/registry/npm/workspace.mts'
import type { ReleaseSubject } from '../../../../../.vowen/scripts/release/subject.mts'

interface LogEntry {
  level: 'fail' | 'log' | 'success'
  message: string
}

interface MockState {
  approveHandoffCalls: number
  defaultPackResult: string | undefined
  diagnoseCalls: Array<Record<string, unknown>>
  diagnoseLines: string[]
  events: string[]
  fetchPublishedStateResult: {
    latest: string | undefined
    versions: string[]
  }
  hasMachineBuilt: (manifest: Record<string, unknown>) => boolean
  isAlreadyPublishedResult: boolean
  isStagingExpectedResult: boolean
  layout: NpmWorkspaceLayout
  logs: LogEntry[]
  matchEvidenceResult: (
    config: Record<string, unknown>,
  ) => Record<string, unknown>
  preflightResult: boolean
  releaseBehindLiveGateCalls: Array<Record<string, unknown>>
  releaseBehindLiveGateInvokeIsLive: boolean
  releaseBehindLiveGateResult: boolean
  rootPath: string
  runCaptureCalls: Array<{
    args: readonly string[]
    cmd: string
    cwd: string
  }>
  runCaptureHandler: (
    cmd: string,
    args: readonly string[],
    cwd: string,
  ) => Promise<{ code: number; stdout: string }>
  stageCommand: { argsPrefix: string[]; command: string }
  subject: ReleaseSubject
  uploadCalls: Array<Record<string, unknown>>
  uploadHandler: (config: Record<string, unknown>) => Promise<NpmUploadResult>
  verifyPlatformCalls: Array<{
    entry: Record<string, unknown>
    member: Record<string, unknown>
    options: Record<string, unknown>
  }>
  verifyPlatformResult: boolean
  workspacePublishCalls: Array<{
    layout: NpmWorkspaceLayout
    mode: string
    options: Record<string, unknown>
    tag: string
  }>
}

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-staged-test-'))
const dlDirsToCleanup: string[] = []
const MOCK_KEY = Symbol.for('vowen.test.npmStagedMocks')

const defaultManifestPath = path.join(tempRoot, 'package.json')
writeFileSync(
  defaultManifestPath,
  JSON.stringify({ name: '@vowen/demo', version: '1.2.3' }),
  'utf8',
)

const defaultSubject: ReleaseSubject = {
  changelogPath: path.join(tempRoot, 'CHANGELOG.md'),
  dir: tempRoot,
  manifestPath: defaultManifestPath,
  name: '@vowen/demo',
  packDir: tempRoot,
  readmePath: path.join(tempRoot, 'README.md'),
  redirected: false,
  repository: 'https://github.com/vowen/demo',
  rootPath: tempRoot,
  version: '1.2.3',
}

const mockState: MockState = {
  approveHandoffCalls: 0,
  defaultPackResult: undefined,
  diagnoseCalls: [],
  diagnoseLines: ['diagnosis-line-1', 'diagnosis-line-2'],
  events: [],
  fetchPublishedStateResult: { latest: undefined, versions: [] },
  hasMachineBuilt: () => false,
  isAlreadyPublishedResult: true,
  isStagingExpectedResult: false,
  layout: { kind: 'single' },
  logs: [],
  matchEvidenceResult: config => ({ ...config, matched: true }),
  preflightResult: true,
  releaseBehindLiveGateCalls: [],
  releaseBehindLiveGateInvokeIsLive: true,
  releaseBehindLiveGateResult: true,
  rootPath: tempRoot,
  runCaptureCalls: [],
  runCaptureHandler: async () => ({ code: 0, stdout: '' }),
  stageCommand: { argsPrefix: ['exec', 'npm'], command: '/mock/pnpm' },
  subject: defaultSubject,
  uploadCalls: [],
  uploadHandler: async () => ({
    code: 0,
    output: 'uploaded',
    postureOk: true,
    ran: true,
  }),
  verifyPlatformCalls: [],
  verifyPlatformResult: true,
  workspacePublishCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const targetUrl = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/registry/npm/staged.mts'),
).href

const WRAPPER_SOURCES = new Map<string, string>([
  [
    'mock:staged-release',
    `
      const state = globalThis[Symbol.for('vowen.test.npmStagedMocks')]
      export async function releaseBehindLiveGate(config) {
        state.releaseBehindLiveGateCalls.push(config)
        if (state.releaseBehindLiveGateInvokeIsLive) {
          await config.isLive()
        }
        return state.releaseBehindLiveGateResult
      }
    `,
  ],
  [
    'mock:staged-reg-shared',
    `
      const state = globalThis[Symbol.for('vowen.test.npmStagedMocks')]
      export const logger = {
        fail: message => state.logs.push({ level: 'fail', message }),
        log: message => state.logs.push({ level: 'log', message }),
        success: message => state.logs.push({ level: 'success', message }),
      }
      export const rootPath = state.rootPath
      export async function runCapture(cmd, args, cwd) {
        state.runCaptureCalls.push({ args: [...args], cmd, cwd })
        return state.runCaptureHandler(cmd, args, cwd)
      }
    `,
  ],
  [
    'mock:staged-pin-readme',
    `
      const state = globalThis[Symbol.for('vowen.test.npmStagedMocks')]
      export async function withPinnedReadme(target, fn) {
        state.events.push('pin:' + target.readmePath)
        return await fn()
      }
    `,
  ],
  [
    'mock:staged-default-pack',
    `
      const state = globalThis[Symbol.for('vowen.test.npmStagedMocks')]
      export async function defaultPackTarball(name, version) {
        state.events.push('pack:' + name + '@' + version)
        return state.defaultPackResult
      }
      export function pinTargetFor(pkg) {
        return {
          readmePath: pkg.readmePath,
          repository: pkg.repository,
          rootPath: pkg.rootPath,
          version: pkg.version,
        }
      }
    `,
  ],
  [
    'mock:staged-pack-manifest',
    `
      const state = globalThis[Symbol.for('vowen.test.npmStagedMocks')]
      export async function withPrunedPackManifest(dir, fn) {
        state.events.push('prune:' + dir)
        return await fn()
      }
    `,
  ],
  [
    'mock:staged-pack-preflight',
    `
      const state = globalThis[Symbol.for('vowen.test.npmStagedMocks')]
      export async function verifyPackedPayload(config) {
        state.events.push('preflight:' + config.name + '@' + config.version)
        return state.preflightResult
      }
    `,
  ],
  [
    'mock:staged-publish-command',
    `
      const state = globalThis[Symbol.for('vowen.test.npmStagedMocks')]
      export async function uploadNpmPackage(config) {
        state.uploadCalls.push(config)
        return await state.uploadHandler(config)
      }
    `,
  ],
  [
    'mock:staged-publish-failure',
    `
      const state = globalThis[Symbol.for('vowen.test.npmStagedMocks')]
      export async function diagnosePublishFailure(config) {
        state.diagnoseCalls.push(config)
        return state.diagnoseLines
      }
    `,
  ],
  [
    'mock:staged-registry',
    `
      const state = globalThis[Symbol.for('vowen.test.npmStagedMocks')]
      export async function fetchPublishedState(name) {
        state.events.push('fetchPublishedState:' + name)
        return state.fetchPublishedStateResult
      }
      export async function isAlreadyPublished(name, version) {
        state.events.push('isAlreadyPublished:' + name + '@' + version)
        return state.isAlreadyPublishedResult
      }
    `,
  ],
  [
    'mock:staged-npm-shared',
    `
      const state = globalThis[Symbol.for('vowen.test.npmStagedMocks')]
      export async function isStagingExpected(name) {
        state.events.push('isStagingExpected:' + name)
        return state.isStagingExpectedResult
      }
      export function logNpmApproveHandoff() {
        state.approveHandoffCalls += 1
      }
      export function matchNpmStageUploadEvidence(config) {
        return state.matchEvidenceResult(config)
      }
    `,
  ],
  [
    'mock:staged-stage-command',
    `
      const state = globalThis[Symbol.for('vowen.test.npmStagedMocks')]
      export function resolveNpmStageCommand() {
        return state.stageCommand
      }
    `,
  ],
  [
    'mock:staged-workspace',
    `
      const state = globalThis[Symbol.for('vowen.test.npmStagedMocks')]
      export async function runWorkspacePublish(mode, tag, layout, options) {
        state.workspacePublishCalls.push({ layout, mode, options, tag })
      }
      export async function verifyStagedPlatformEntry(entry, member, options) {
        state.verifyPlatformCalls.push({ entry, member, options })
        return state.verifyPlatformResult
      }
    `,
  ],
  [
    'mock:staged-workspace-plan',
    `
      const state = globalThis[Symbol.for('vowen.test.npmStagedMocks')]
      export function hasMachineBuiltPayload(manifest) {
        return state.hasMachineBuilt(manifest)
      }
    `,
  ],
  [
    'mock:staged-workspace-layout',
    `
      const state = globalThis[Symbol.for('vowen.test.npmStagedMocks')]
      export function resolveNpmWorkspaceLayout() {
        return state.layout
      }
    `,
  ],
  [
    'mock:staged-subject',
    `
      const state = globalThis[Symbol.for('vowen.test.npmStagedMocks')]
      export function resolveReleaseSubject() {
        return state.subject
      }
    `,
  ],
])

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl) {
      const mapping: Record<string, string> = {
        '../release.mts': 'mock:staged-release',
        '../shared.mts': 'mock:staged-reg-shared',
        '../pin-readme.mts': 'mock:staged-pin-readme',
        './default-pack-tarball.mts': 'mock:staged-default-pack',
        './pack-manifest.mts': 'mock:staged-pack-manifest',
        './pack-preflight.mts': 'mock:staged-pack-preflight',
        './publish-command.mts': 'mock:staged-publish-command',
        './publish-failure.mts': 'mock:staged-publish-failure',
        './registry.mts': 'mock:staged-registry',
        './shared.mts': 'mock:staged-npm-shared',
        './stage-command.mts': 'mock:staged-stage-command',
        './staged-workspace.mts': 'mock:staged-workspace',
        './workspace-plan.mts': 'mock:staged-workspace-plan',
        './workspace.mts': 'mock:staged-workspace-layout',
        '../../release/subject.mts': 'mock:staged-subject',
      }
      const mapped = mapping[specifier]
      if (mapped) {
        return { shortCircuit: true, url: mapped }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  compareExtractedTarballs,
  defaultDownloadStagedTarball,
  runDirect,
  runStaged,
  stageAction,
  verifyStagedEntry,
  verifyStagedEntryRouted,
} =
  (await import('../../../../../.vowen/scripts/registry/npm/staged.mts')) as typeof StagedModule

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  for (const dir of dlDirsToCleanup) {
    rmSync(dir, { recursive: true, force: true })
  }
  rmSync(tempRoot, { recursive: true, force: true })
})

function resetMocks(): void {
  mockState.approveHandoffCalls = 0
  mockState.defaultPackResult = undefined
  mockState.diagnoseCalls = []
  mockState.diagnoseLines = ['diagnosis-line-1', 'diagnosis-line-2']
  mockState.events = []
  mockState.fetchPublishedStateResult = { latest: undefined, versions: [] }
  mockState.hasMachineBuilt = () => false
  mockState.isAlreadyPublishedResult = true
  mockState.isStagingExpectedResult = false
  mockState.layout = { kind: 'single' }
  mockState.logs = []
  mockState.matchEvidenceResult = config => ({ ...config, matched: true })
  mockState.preflightResult = true
  mockState.releaseBehindLiveGateCalls = []
  mockState.releaseBehindLiveGateInvokeIsLive = true
  mockState.releaseBehindLiveGateResult = true
  mockState.runCaptureCalls = []
  mockState.runCaptureHandler = async () => ({ code: 0, stdout: '' })
  mockState.stageCommand = {
    argsPrefix: ['exec', 'npm'],
    command: '/mock/pnpm',
  }
  mockState.subject = { ...defaultSubject }
  mockState.uploadCalls = []
  mockState.uploadHandler = async () => ({
    code: 0,
    output: 'uploaded',
    postureOk: true,
    ran: true,
  })
  mockState.verifyPlatformCalls = []
  mockState.verifyPlatformResult = true
  mockState.workspacePublishCalls = []
}

function createTempTarball(name: string, content = 'tarball-bytes'): string {
  const filePath = path.join(tempRoot, name)
  writeFileSync(filePath, content, 'utf8')
  return filePath
}

test('stageAction returns already-published when target matches latest or versions list', () => {
  assert.equal(
    stageAction({
      publishedLatest: '1.2.3',
      publishedVersions: [],
      target: '1.2.3',
    }),
    'already-published',
  )
  assert.equal(
    stageAction({
      publishedLatest: '1.0.0',
      publishedVersions: ['1.0.0', '1.2.3'],
      target: '1.2.3',
    }),
    'already-published',
  )
  assert.equal(
    stageAction({
      publishedLatest: '1.0.0',
      publishedVersions: ['1.0.0'],
      target: '1.2.3',
    }),
    'stage',
  )
})

test('runStaged delegates to runWorkspacePublish for multi-package layouts', async () => {
  resetMocks()
  mockState.layout = {
    kind: 'multi',
    packages: [],
    rootManifest: { name: 'root' },
  } as unknown as NpmWorkspaceLayout
  const tarballs = new Map([['@vowen/a', '/tmp/a.tgz']])
  const onStageUploaded = async () => {}

  await runStaged('latest', {
    dryRun: true,
    onStageUploaded,
    tarballs,
  })

  assert.equal(mockState.workspacePublishCalls.length, 1)
  assert.equal(mockState.workspacePublishCalls[0]?.mode, 'staged')
  assert.equal(mockState.workspacePublishCalls[0]?.tag, 'latest')
  assert.equal(mockState.workspacePublishCalls[0]?.options.dryRun, true)
  assert.equal(mockState.workspacePublishCalls[0]?.options.tarballs, tarballs)
  assert.equal(
    mockState.workspacePublishCalls[0]?.options.onStageUploaded,
    onStageUploaded,
  )
})

test('runStaged exits early when target version is already published', async () => {
  resetMocks()
  mockState.fetchPublishedStateResult = {
    latest: '1.2.3',
    versions: ['1.2.3'],
  }

  await runStaged('latest', { dryRun: true })

  assert.equal(mockState.uploadCalls.length, 0)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'log' && l.message.includes('[dry-run]'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'success' && l.message.includes('already published'),
    ),
  )
})

test('runStaged throws when tarballs map is missing entry or defaultPackTarball returns undefined', async () => {
  resetMocks()
  await assert.rejects(
    runStaged('latest', { dryRun: false, tarballs: new Map() }),
    /Missing reserved tarball for @vowen\/demo/,
  )

  resetMocks()
  mockState.defaultPackResult = undefined
  await assert.rejects(
    runStaged('latest', { dryRun: false }),
    /Cannot pack @vowen\/demo@1\.2\.3 before staging/,
  )
})

test('runStaged throws on preflight failure and deletes non-reserved tarball', async () => {
  resetMocks()
  const packed = createTempTarball('staged-preflight-fail.tgz')
  mockState.defaultPackResult = packed
  mockState.preflightResult = false

  await assert.rejects(
    runStaged('latest', { dryRun: false }),
    /Staged publish preflight failed/,
  )

  assert.equal(existsSync(packed), false)
  assert.equal(mockState.uploadCalls.length, 0)
})

test('runStaged throws with diagnosis on non-zero upload exit and on bad credential posture', async () => {
  resetMocks()
  const packed = createTempTarball('staged-upload-fail.tgz')
  mockState.defaultPackResult = packed
  mockState.uploadHandler = async () => ({
    code: 2,
    output: 'E403 forbidden',
    postureOk: true,
    ran: true,
  })

  await assert.rejects(runStaged('next', { dryRun: false }), err => {
    assert.match((err as Error).message, /pnpm stage publish exited 2\./)
    assert.match((err as Error).message, /diagnosis-line-1/)
    assert.match((err as Error).message, /diagnosis-line-2/)
    return true
  })
  assert.equal(mockState.diagnoseCalls.length, 1)
  assert.equal(existsSync(packed), false)

  resetMocks()
  const reserved = createTempTarball('staged-bad-posture.tgz')
  mockState.uploadHandler = async () => ({
    code: 0,
    output: 'ok',
    postureOk: false,
    ran: true,
  })

  await assert.rejects(
    runStaged('latest', {
      dryRun: false,
      tarballs: new Map([['@vowen/demo', reserved]]),
    }),
    /Staged upload used the wrong credential/,
  )
  // Reserved tarballs are preserved by the finally block.
  assert.equal(existsSync(reserved), true)
})

test('runStaged handles dry-run and non-dry-run success including onStageUploaded evidence', async () => {
  resetMocks()
  const dryTarball = createTempTarball('staged-dry.tgz')
  mockState.defaultPackResult = dryTarball
  let recordedCount = 0
  await runStaged('latest', {
    dryRun: true,
    onStageUploaded: async () => {
      recordedCount += 1
    },
  })
  assert.equal(recordedCount, 0)
  assert.equal(mockState.uploadCalls[0]?.onUploaded, undefined)
  assert.equal(mockState.approveHandoffCalls, 0)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'success' && l.message.includes('Dry-run complete'),
    ),
  )

  resetMocks()
  const content = Buffer.from('real-staged-tarball-payload')
  const reserved = createTempTarball('staged-live.tgz', content.toString())
  const expectedDigest = hashBuffer(content)
  const recordedEvidence: Array<Record<string, unknown>> = []
  mockState.uploadHandler = async config => {
    const onUploaded = config.onUploaded as
      | ((uploaded: { output: string }) => Promise<void>)
      | undefined
    assert.ok(onUploaded)
    await onUploaded({ output: 'stage-output-text' })
    return { code: 0, output: 'stage-output-text', postureOk: true, ran: true }
  }

  await runStaged('beta', {
    dryRun: false,
    onStageUploaded: async evidence => {
      recordedEvidence.push(evidence as unknown as Record<string, unknown>)
    },
    tarballs: new Map([['@vowen/demo', reserved]]),
  })

  assert.equal(recordedEvidence.length, 1)
  assert.deepEqual(recordedEvidence[0], {
    distTag: 'beta',
    matched: true,
    name: '@vowen/demo',
    output: 'stage-output-text',
    sha1: expectedDigest.shasum,
    sha512: expectedDigest.integrity.slice('sha512-'.length),
    version: '1.2.3',
  })
  assert.equal(mockState.approveHandoffCalls, 1)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'success' &&
        l.message.includes('Staged @vowen/demo@1.2.3.'),
    ),
  )
})

test('runDirect delegates to runWorkspacePublish for multi-package layouts', async () => {
  resetMocks()
  mockState.layout = {
    kind: 'multi',
    packages: [],
    rootManifest: { name: 'root' },
  } as unknown as NpmWorkspaceLayout

  await runDirect('latest', { dryRun: true })

  assert.equal(mockState.workspacePublishCalls.length, 1)
  assert.equal(mockState.workspacePublishCalls[0]?.mode, 'direct')
  assert.equal(mockState.workspacePublishCalls[0]?.tag, 'latest')
  assert.equal(mockState.workspacePublishCalls[0]?.options.dryRun, true)
})

test('runDirect handles already-published packages and release gate success/failure', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  resetMocks()
  mockState.fetchPublishedStateResult = {
    latest: '1.2.3',
    versions: ['1.2.3'],
  }
  mockState.releaseBehindLiveGateResult = true
  process.exitCode = 0

  await runDirect('latest', { dryRun: true })

  assert.equal(process.exitCode, 0)
  assert.equal(mockState.releaseBehindLiveGateCalls.length, 1)
  assert.ok(mockState.events.includes('isAlreadyPublished:@vowen/demo@1.2.3'))

  resetMocks()
  mockState.fetchPublishedStateResult = {
    latest: '1.2.3',
    versions: ['1.2.3'],
  }
  mockState.releaseBehindLiveGateResult = false
  process.exitCode = 0

  await runDirect('latest', { dryRun: false })
  assert.equal(process.exitCode, 1)
})

test('runDirect refuses when staging is expected or packing fails or preflight fails', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  resetMocks()
  mockState.isStagingExpectedResult = true
  process.exitCode = 0
  await runDirect('latest', { dryRun: false })
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' && l.message.includes('downgrade the trust signal'),
    ),
  )

  resetMocks()
  mockState.defaultPackResult = undefined
  process.exitCode = 0
  await runDirect('latest', { dryRun: false })
  assert.equal(process.exitCode, 1)

  resetMocks()
  const packed = createTempTarball('direct-preflight-fail.tgz')
  mockState.defaultPackResult = packed
  mockState.preflightResult = false
  process.exitCode = 0
  await runDirect('latest', { dryRun: false })
  assert.equal(process.exitCode, 1)
  assert.equal(existsSync(packed), false)
})

test('runDirect handles upload failure, bad posture, dry-run, and live publish gate', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  resetMocks()
  mockState.defaultPackResult = createTempTarball('direct-upload-fail.tgz')
  mockState.uploadHandler = async () => ({
    code: 7,
    output: 'E401 auth error',
    postureOk: true,
    ran: true,
  })
  process.exitCode = 0
  await runDirect('latest', { dryRun: false })
  assert.equal(process.exitCode, 7)
  assert.equal(mockState.diagnoseCalls[0]?.mode, 'direct')
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message === 'diagnosis-line-1',
    ),
  )

  resetMocks()
  mockState.defaultPackResult = createTempTarball('direct-bad-posture.tgz')
  mockState.uploadHandler = async () => ({
    code: 0,
    output: 'ok',
    postureOk: false,
    ran: true,
  })
  process.exitCode = 0
  await runDirect('latest', { dryRun: false })
  assert.equal(process.exitCode, 1)

  resetMocks()
  mockState.defaultPackResult = createTempTarball('direct-dry.tgz')
  process.exitCode = 0
  await runDirect('latest', { dryRun: true })
  assert.equal(process.exitCode, 0)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'success' && l.message.includes('Dry-run complete'),
    ),
  )

  resetMocks()
  mockState.defaultPackResult = createTempTarball('direct-live-ok.tgz')
  mockState.releaseBehindLiveGateResult = true
  process.exitCode = 0
  await runDirect('latest', { dryRun: false })
  assert.equal(process.exitCode, 0)
  assert.ok(mockState.events.includes('isAlreadyPublished:@vowen/demo@1.2.3'))
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'success' &&
        l.message.includes('Published @vowen/demo@1.2.3 directly.'),
    ),
  )

  resetMocks()
  mockState.defaultPackResult = createTempTarball('direct-live-fail.tgz')
  mockState.releaseBehindLiveGateResult = false
  process.exitCode = 0
  await runDirect('latest', { dryRun: false })
  assert.equal(process.exitCode, 1)
})

test('defaultDownloadStagedTarball handles non-zero exit, missing tgz, and found tgz', async () => {
  resetMocks()
  mockState.runCaptureHandler = async (_cmd, _args, cwd) => {
    dlDirsToCleanup.push(cwd)
    return { code: 1, stdout: '' }
  }
  assert.equal(await defaultDownloadStagedTarball('stage-fail'), undefined)

  resetMocks()
  mockState.runCaptureHandler = async (_cmd, _args, cwd) => {
    dlDirsToCleanup.push(cwd)
    writeFileSync(path.join(cwd, 'notes.txt'), 'not a tarball', 'utf8')
    return { code: 0, stdout: '' }
  }
  assert.equal(
    await defaultDownloadStagedTarball('stage-empty', {
      resolveStageCommand: () => ({
        argsPrefix: ['custom'],
        command: 'npm-cli',
      }),
    }),
    undefined,
  )
  assert.equal(mockState.runCaptureCalls[0]?.cmd, 'npm-cli')
  assert.deepEqual(mockState.runCaptureCalls[0]?.args, [
    'custom',
    'stage',
    'download',
    'stage-empty',
  ])

  resetMocks()
  let downloadedDir = ''
  mockState.runCaptureHandler = async (_cmd, _args, cwd) => {
    downloadedDir = cwd
    dlDirsToCleanup.push(cwd)
    writeFileSync(path.join(cwd, 'pkg-1.2.3.tgz'), 'tgz-bytes', 'utf8')
    return { code: 0, stdout: '' }
  }
  const found = await defaultDownloadStagedTarball('stage-ok')
  assert.equal(found, path.join(downloadedDir, 'pkg-1.2.3.tgz'))
})

test('compareExtractedTarballs reports tar failure, equal contents with region normalization, and truncated diffs', async () => {
  resetMocks()
  mockState.runCaptureHandler = async () => ({ code: 2, stdout: '' })
  const tarFail = await compareExtractedTarballs('/a.tgz', '/b.tgz')
  assert.equal(tarFail.equal, false)
  assert.match(tarFail.detail, /tar -xzf \/a\.tgz exited 2/)

  resetMocks()
  mockState.runCaptureHandler = async (_cmd, args) => {
    const tarPath = args[1]
    const outDir = args[3]!
    if (tarPath === '/tar-a.tgz') {
      mkdirSync(path.join(outDir, 'package', 'lib'), { recursive: true })
      writeFileSync(
        path.join(outDir, 'package', 'lib', 'index.js'),
        '//#region a\nexport const x = 1\n//#endregion\n',
        'utf8',
      )
      writeFileSync(path.join(outDir, 'package', 'README.md'), 'hello', 'utf8')
    } else {
      mkdirSync(path.join(outDir, 'package', 'lib'), { recursive: true })
      writeFileSync(
        path.join(outDir, 'package', 'lib', 'index.js'),
        'export const x = 1\n',
        'utf8',
      )
      writeFileSync(path.join(outDir, 'package', 'README.md'), 'hello', 'utf8')
    }
    return { code: 0, stdout: '' }
  }
  const equalRes = await compareExtractedTarballs('/tar-a.tgz', '/tar-b.tgz')
  assert.deepEqual(equalRes, {
    detail: '2 file(s) equal',
    equal: true,
  })

  resetMocks()
  mockState.runCaptureHandler = async (_cmd, args) => {
    const tarPath = args[1]
    const outDir = args[3]!
    if (tarPath === '/diff-a.tgz') {
      for (let i = 0; i < 6; i += 1) {
        writeFileSync(path.join(outDir, `only-a-${i}.txt`), 'a', 'utf8')
        writeFileSync(path.join(outDir, `both-${i}.txt`), 'v1', 'utf8')
      }
    } else {
      for (let i = 0; i < 6; i += 1) {
        writeFileSync(path.join(outDir, `both-${i}.txt`), 'v2', 'utf8')
        writeFileSync(path.join(outDir, `only-b-${i}.txt`), 'b', 'utf8')
      }
    }
    return { code: 0, stdout: '' }
  }
  const diffRes = await compareExtractedTarballs('/diff-a.tgz', '/diff-b.tgz')
  assert.equal(diffRes.equal, false)
  assert.equal(diffRes.detail.split('; ').length, 10)
  assert.match(diffRes.detail, /only in first:/)
  assert.match(diffRes.detail, /content differs:/)

  resetMocks()
  mockState.runCaptureHandler = async (_cmd, args) => {
    const tarPath = args[1]
    const outDir = args[3]!
    writeFileSync(path.join(outDir, 'shared.txt'), 'same', 'utf8')
    if (tarPath === '/extra-b.tgz') {
      writeFileSync(path.join(outDir, 'only-b.txt'), 'extra', 'utf8')
    }
    return { code: 0, stdout: '' }
  }
  const onlySecondRes = await compareExtractedTarballs(
    '/base-a.tgz',
    '/extra-b.tgz',
  )
  assert.deepEqual(onlySecondRes, {
    detail: 'only in second: only-b.txt',
    equal: false,
  })
})

test('verifyStagedEntry covers validation, missing pack, hash match, download failure, content mismatch, and fallback match', async () => {
  resetMocks()
  assert.equal(
    await verifyStagedEntry({
      name: '',
      shasum: 'abc',
      stageId: 'id-1',
      version: '1.0.0',
    }),
    false,
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('missing name/version/stageId'),
    ),
  )

  resetMocks()
  assert.equal(
    await verifyStagedEntry({
      name: '@vowen/demo',
      shasum: undefined,
      stageId: 'id-1',
      version: '1.0.0',
    }),
    false,
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('no server-side shasum'),
    ),
  )

  resetMocks()
  mockState.defaultPackResult = undefined
  assert.equal(
    await verifyStagedEntry({
      name: '@vowen/demo',
      shasum: 'abc',
      stageId: 'id-1',
      version: '1.0.0',
    }),
    false,
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('could not pack'),
    ),
  )

  resetMocks()
  const matchingBytes = Buffer.from('matching-tarball-content')
  const matchingTarball = createTempTarball(
    'verify-match.tgz',
    matchingBytes.toString(),
  )
  const matchingDigest = hashBuffer(matchingBytes)
  mockState.defaultPackResult = matchingTarball
  assert.equal(
    await verifyStagedEntry({
      name: '@vowen/demo',
      shasum: matchingDigest.shasum,
      stageId: 'id-match',
      version: '1.2.3',
    }),
    true,
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'log' &&
        l.message.includes('local pack sha1 matches npm staging'),
    ),
  )

  resetMocks()
  mockState.runCaptureHandler = async (_cmd, _args, cwd) => {
    dlDirsToCleanup.push(cwd)
    return { code: 1, stdout: '' }
  }
  assert.equal(
    await verifyStagedEntry(
      {
        name: '@vowen/demo',
        shasum: '0000000000000000000000000000000000000000',
        stageId: 'id-dl-fail',
        version: '1.2.3',
      },
      {
        hashLocalTarball: () => ({
          integrity: 'sha512-abc',
          shasum: '1111111111111111111111111111111111111111',
        }),
        packTarball: async () => '/local.tgz',
      },
    ),
    false,
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('staged tarball could not be downloaded'),
    ),
  )

  resetMocks()
  mockState.runCaptureHandler = async (_cmd, args) => {
    const tarPath = args[1]
    const outDir = args[3]!
    writeFileSync(
      path.join(outDir, 'index.js'),
      tarPath === '/staged.tgz' ? 'staged' : 'local',
      'utf8',
    )
    return { code: 0, stdout: '' }
  }
  assert.equal(
    await verifyStagedEntry(
      {
        name: '@vowen/demo',
        shasum: '0000',
        stageId: 'id-diff',
        version: '1.2.3',
      },
      {
        downloadStagedTarball: async () => '/staged.tgz',
        hashLocalTarball: () => ({ integrity: 'sha512-a', shasum: '1111' }),
        packTarball: async () => '/local.tgz',
      },
    ),
    false,
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('EXTRACTED CONTENTS'),
    ),
  )

  resetMocks()
  mockState.runCaptureHandler = async (_cmd, args) => {
    const outDir = args[3]!
    writeFileSync(path.join(outDir, 'index.js'), 'identical', 'utf8')
    return { code: 0, stdout: '' }
  }
  assert.equal(
    await verifyStagedEntry(
      {
        name: '@vowen/demo',
        shasum: '0000',
        stageId: 'id-content-eq',
        version: '1.2.3',
      },
      {
        downloadStagedTarball: async () => '/staged.tgz',
        hashLocalTarball: () => ({ integrity: 'sha512-a', shasum: '1111' }),
        packTarball: async () => '/local.tgz',
      },
    ),
    true,
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'success' &&
        l.message.includes('staged contents match the local pack'),
    ),
  )
})

test('verifyStagedEntryRouted routes platform/machine-built packages and standard packages appropriately', async () => {
  resetMocks()
  mockState.layout = { kind: 'single' }
  const singleTarball = createTempTarball('routed-single.tgz', 'single-bytes')
  mockState.defaultPackResult = singleTarball
  const singleDigest = hashBuffer(Buffer.from('single-bytes'))

  assert.equal(
    await verifyStagedEntryRouted({
      name: '@vowen/demo',
      shasum: singleDigest.shasum,
      stageId: 'id-single',
      version: '1.2.3',
    }),
    true,
  )
  assert.equal(mockState.verifyPlatformCalls.length, 0)

  resetMocks()
  mockState.layout = {
    kind: 'multi',
    packages: [
      {
        dir: path.join(tempRoot, 'packages', 'plat'),
        manifest: { name: '@vowen/plat', version: '1.2.3' },
        name: '@vowen/plat',
        platform: { os: 'darwin', cpu: 'arm64' },
        version: '1.2.3',
      },
      {
        dir: path.join(tempRoot, 'packages', 'native'),
        manifest: { name: 'native-pkg', version: '2.0.0' },
        name: 'native-pkg',
        platform: undefined,
        version: '2.0.0',
      },
    ],
    rootManifest: { name: 'root' },
  } as unknown as NpmWorkspaceLayout
  mockState.hasMachineBuilt = manifest => manifest.name === 'native-pkg'

  // Platform verification fails -> returns false without copying asset.
  mockState.verifyPlatformResult = false
  assert.equal(
    await verifyStagedEntryRouted({
      name: '@vowen/plat',
      shasum: 'abc',
      stageId: 'id-plat-fail',
      version: '1.2.3',
    }),
    false,
  )
  assert.equal(mockState.runCaptureCalls.length, 0)

  // Platform verification succeeds and staged download returns a tgz -> copied to rootPath.
  resetMocks()
  mockState.layout = {
    kind: 'multi',
    packages: [
      {
        dir: path.join(tempRoot, 'packages', 'plat'),
        manifest: { name: '@vowen/plat', version: '1.2.3' },
        name: '@vowen/plat',
        platform: { os: 'darwin', cpu: 'arm64' },
        version: '1.2.3',
      },
      {
        dir: path.join(tempRoot, 'packages', 'native'),
        manifest: { name: 'native-pkg', version: '2.0.0' },
        name: 'native-pkg',
        platform: undefined,
        version: '2.0.0',
      },
    ],
    rootManifest: { name: 'root' },
  } as unknown as NpmWorkspaceLayout
  mockState.hasMachineBuilt = manifest => manifest.name === 'native-pkg'
  mockState.verifyPlatformResult = true
  mockState.runCaptureHandler = async (_cmd, _args, cwd) => {
    dlDirsToCleanup.push(cwd)
    writeFileSync(
      path.join(cwd, 'downloaded.tgz'),
      'staged-platform-tgz',
      'utf8',
    )
    return { code: 0, stdout: '' }
  }
  assert.equal(
    await verifyStagedEntryRouted({
      name: '@vowen/plat',
      shasum: 'abc',
      stageId: 'id-plat-ok',
      version: '1.2.3',
    }),
    true,
  )
  const copiedAsset = path.join(tempRoot, 'vowen-plat-1.2.3.tgz')
  assert.equal(readFileSync(copiedAsset, 'utf8'), 'staged-platform-tgz')

  // Machine-built package succeeds but download returns undefined -> still returns true.
  mockState.runCaptureHandler = async (_cmd, _args, cwd) => {
    dlDirsToCleanup.push(cwd)
    return { code: 1, stdout: '' }
  }
  assert.equal(
    await verifyStagedEntryRouted({
      name: 'native-pkg',
      shasum: 'def',
      stageId: 'id-native-no-dl',
      version: '2.0.0',
    }),
    true,
  )
})
