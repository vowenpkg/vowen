import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { withEnv } from '../../../../../.vowen/scripts/env/rewire.mts'
import type { ScriptMeta } from '../../../../../.vowen/scripts/process/main/run.mts'
import type { NpmReleaseSourceBinding } from '../../../../../.vowen/scripts/registry/npm/approve.mts'
import type { PreparedNpmReleaseArtifact } from '../../../../../.vowen/scripts/npm/publish/artifact/prepare.mts'

const MOCK_KEY = Symbol.for('vowen.test.npmPublishRunCliMocks')
const VALID_SHA = '0123456789abcdef0123456789abcdef01234567'
const OTHER_SHA = 'fedcba9876543210fedcba9876543210fedcba98'
const TEST_ROOT = '/tmp/vowen-mock-root'

interface LogEntry {
  level: 'log' | 'warn' | 'fail'
  message: string
}

interface RunCliMockState {
  ci: boolean
  isMain: boolean
  isMainCalls: string[]
  runMainCalls: Array<{ main: () => Promise<void>; meta: ScriptMeta }>
  logs: LogEntry[]
  approveCalls: Array<{
    dryRun?: boolean
    otp?: string
    sourceBinding?: NpmReleaseSourceBinding
    yes?: boolean
  }>
  stagedCalls: Array<{ distTag: string; options: Record<string, unknown> }>
  runStagedImpl: (
    distTag: string,
    options: Record<string, unknown>,
  ) => Promise<void>
  bumpCalls: Array<Record<string, unknown>>
  bumpResult: { sha?: string; pullRequestUrl?: string } | undefined
  reservedSource: { version: string }
  recordStoreCalls: number
  recordStoreError: Error | undefined
  workflowPath: string | undefined
  preparedArtifact: PreparedNpmReleaseArtifact | undefined
  prepareArtifactCalls: string[]
  withVerifiedCalls: Array<PreparedNpmReleaseArtifact | undefined>
  evidenceRecorderCalls: Array<Record<string, unknown>>
  reserveCalls: Array<{
    sha: string
    options: Record<string, unknown> | undefined
  }>
  reservationResult: { tarballs: string[]; cleanup: () => void } | undefined
  reservationCleanupCount: number
}

const mockState: RunCliMockState = {
  ci: false,
  isMain: true,
  isMainCalls: [],
  runMainCalls: [],
  logs: [],
  approveCalls: [],
  stagedCalls: [],
  runStagedImpl: async () => {},
  bumpCalls: [],
  bumpResult: undefined,
  reservedSource: { version: '1.2.3' },
  recordStoreCalls: 0,
  recordStoreError: undefined,
  workflowPath: undefined,
  preparedArtifact: undefined,
  prepareArtifactCalls: [],
  withVerifiedCalls: [],
  evidenceRecorderCalls: [],
  reserveCalls: [],
  reservationResult: undefined,
  reservationCleanupCount: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const resolveUrl = (relativePath: string) =>
  pathToFileURL(fileURLToPath(new URL(relativePath, import.meta.url))).href

const TARGET_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/npm/publish/run-cli.mts',
    import.meta.url,
  ),
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href

const URLS = {
  ci: resolveUrl('../../../../../.vowen/scripts/env/ci.mts'),
  approve: resolveUrl('../../../../../.vowen/scripts/registry/npm/approve.mts'),
  bump: resolveUrl('../../../../../.vowen/scripts/registry/npm/bump.mts'),
  npmShared: resolveUrl(
    '../../../../../.vowen/scripts/registry/npm/shared.mts',
  ),
  staged: resolveUrl('../../../../../.vowen/scripts/registry/npm/staged.mts'),
  reserve: resolveUrl(
    '../../../../../.vowen/scripts/registry/npm/reserve-release.mts',
  ),
  recordStore: resolveUrl(
    '../../../../../.vowen/scripts/release/record/github.mts',
  ),
  reconcileRun: resolveUrl(
    '../../../../../.vowen/scripts/release/pipeline/reconcile/run.mts',
  ),
  reconcileGithub: resolveUrl(
    '../../../../../.vowen/scripts/release/github/reconcile.mts',
  ),
  evidence: resolveUrl(
    '../../../../../.vowen/scripts/npm/publish/stage/followup/evidence.mts',
  ),
  artifactConfig: resolveUrl(
    '../../../../../.vowen/scripts/npm/publish/artifact/config.mts',
  ),
  artifactResume: resolveUrl(
    '../../../../../.vowen/scripts/npm/publish/artifact/resume.mts',
  ),
  registryShared: resolveUrl(
    '../../../../../.vowen/scripts/registry/shared.mts',
  ),
  isMain: resolveUrl(
    '../../../../../.vowen/scripts/process/is-main-module.mts',
  ),
  runMain: resolveUrl('../../../../../.vowen/scripts/process/main/run.mts'),
}

const MOCK_MODULES: Record<string, string> = {
  'mock:cli-ci': `
    const s = globalThis[Symbol.for('vowen.test.npmPublishRunCliMocks')]
    export function isCI() { return s.ci }
  `,
  'mock:cli-approve': `
    const s = globalThis[Symbol.for('vowen.test.npmPublishRunCliMocks')]
    export async function runApprove(options) { s.approveCalls.push(options) }
  `,
  'mock:cli-bump': `
    const s = globalThis[Symbol.for('vowen.test.npmPublishRunCliMocks')]
    export async function readReservedNpmReleaseSource() { return s.reservedSource }
    export function resolveBumpScript() { return 'bump' }
    export async function runBump(options) {
      s.bumpCalls.push(options)
      return s.bumpResult
    }
  `,
  'mock:cli-npm-shared': `
    export function isStagingExpected() { return false }
    export function parseStageListJson() { return [] }
    export function readStagedShasum() { return '' }
  `,
  'mock:cli-staged': `
    const s = globalThis[Symbol.for('vowen.test.npmPublishRunCliMocks')]
    export async function runStaged(distTag, options) {
      s.stagedCalls.push({ distTag, options })
      return s.runStagedImpl(distTag, options)
    }
    export function verifyStagedEntry() {}
  `,
  'mock:cli-reserve': `
    const s = globalThis[Symbol.for('vowen.test.npmPublishRunCliMocks')]
    export async function reserveNpmRelease(sha, options) {
      s.reserveCalls.push({ sha, options })
      return s.reservationResult
    }
  `,
  'mock:cli-record-store': `
    const s = globalThis[Symbol.for('vowen.test.npmPublishRunCliMocks')]
    export async function createReleaseRecordStore() {
      s.recordStoreCalls += 1
      if (s.recordStoreError) throw s.recordStoreError
      return {}
    }
  `,
  'mock:cli-reconcile-run': `
    export async function ensureTagAndRelease() {}
  `,
  'mock:cli-reconcile-github': `
    export function extractChangelogSection() { return '' }
  `,
  'mock:cli-evidence': `
    const s = globalThis[Symbol.for('vowen.test.npmPublishRunCliMocks')]
    export function createNpmStageEvidenceRecorder(options) {
      s.evidenceRecorderCalls.push(options)
      return async () => {}
    }
  `,
  'mock:cli-artifact-config': `
    const s = globalThis[Symbol.for('vowen.test.npmPublishRunCliMocks')]
    export function readNpmReleaseArtifactWorkflow() { return s.workflowPath }
  `,
  'mock:cli-artifact-resume': `
    const s = globalThis[Symbol.for('vowen.test.npmPublishRunCliMocks')]
    export async function prepareReservedNpmArtifact(workflowPath) {
      s.prepareArtifactCalls.push(workflowPath)
      return s.preparedArtifact
    }
    export async function withVerifiedNpmArtifactBuild(prepared, fn) {
      s.withVerifiedCalls.push(prepared)
      return fn()
    }
  `,
  'mock:cli-registry-shared': `
    const s = globalThis[Symbol.for('vowen.test.npmPublishRunCliMocks')]
    export const rootPath = ${JSON.stringify(TEST_ROOT)}
    export const logger = {
      log(message) { s.logs.push({ level: 'log', message }) },
      warn(message) { s.logs.push({ level: 'warn', message }) },
      fail(message) { s.logs.push({ level: 'fail', message }) },
      info(message) { s.logs.push({ level: 'log', message }) },
      error(message) { s.logs.push({ level: 'fail', message }) },
    }
  `,
  'mock:cli-is-main': `
    const s = globalThis[Symbol.for('vowen.test.npmPublishRunCliMocks')]
    export function isMainModule(url) {
      s.isMainCalls.push(url)
      return s.isMain
    }
  `,
  'mock:cli-run-main': `
    const s = globalThis[Symbol.for('vowen.test.npmPublishRunCliMocks')]
    export function runMain(main, meta) {
      s.runMainCalls.push({ main, meta })
    }
  `,
}

const URL_TO_MOCK: Record<string, string> = {
  [URLS.ci]: 'mock:cli-ci',
  [URLS.approve]: 'mock:cli-approve',
  [URLS.bump]: 'mock:cli-bump',
  [URLS.npmShared]: 'mock:cli-npm-shared',
  [URLS.staged]: 'mock:cli-staged',
  [URLS.reserve]: 'mock:cli-reserve',
  [URLS.recordStore]: 'mock:cli-record-store',
  [URLS.reconcileRun]: 'mock:cli-reconcile-run',
  [URLS.reconcileGithub]: 'mock:cli-reconcile-github',
  [URLS.evidence]: 'mock:cli-evidence',
  [URLS.artifactConfig]: 'mock:cli-artifact-config',
  [URLS.artifactResume]: 'mock:cli-artifact-resume',
  [URLS.registryShared]: 'mock:cli-registry-shared',
  [URLS.isMain]: 'mock:cli-is-main',
  [URLS.runMain]: 'mock:cli-run-main',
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
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      const mockUrl = URL_TO_MOCK[resolved.url]
      if (mockUrl !== undefined) {
        return { shortCircuit: true, url: mockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const {
  assertNpmResumeCandidateChannel,
  releaseWorkflowNudge,
  resolvePublishInvocation,
} = await import('../../../../../.vowen/scripts/npm/publish/run-cli.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetState(): void {
  mockState.ci = false
  mockState.logs.length = 0
  mockState.approveCalls.length = 0
  mockState.stagedCalls.length = 0
  mockState.runStagedImpl = async () => {}
  mockState.bumpCalls.length = 0
  mockState.bumpResult = undefined
  mockState.reservedSource = { version: '1.2.3' }
  mockState.recordStoreCalls = 0
  mockState.recordStoreError = undefined
  mockState.workflowPath = undefined
  mockState.preparedArtifact = undefined
  mockState.prepareArtifactCalls.length = 0
  mockState.withVerifiedCalls.length = 0
  mockState.evidenceRecorderCalls.length = 0
  mockState.reserveCalls.length = 0
  mockState.reservationResult = undefined
  mockState.reservationCleanupCount = 0
}

function withArgv<T>(
  args: readonly string[],
  fn: () => Promise<T> | T,
): Promise<T> {
  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  process.argv = ['node', TARGET_PATH, ...args]
  process.exitCode = undefined
  return Promise.resolve(fn()).finally(() => {
    process.argv = prevArgv
    process.exitCode = prevExitCode
  })
}

test('registers runMain with main and SCRIPT_META on module load', () => {
  assert.deepEqual(mockState.isMainCalls, [TARGET_URL])
  assert.equal(mockState.runMainCalls.length, 1)
  const { meta } = mockState.runMainCalls[0]!
  assert.equal(
    meta.describe,
    'reserves a version tag and stages packages for the publish coordinator',
  )
  assert.equal(meta.json, 'result')
  assert.match(meta.help ?? '', /--approve/)
  assert.match(meta.help ?? '', /--resume-publish/)
})

test('releaseWorkflowNudge returns nudge only for local non-dry-run staged runs', () => {
  assert.equal(
    releaseWorkflowNudge({ ci: true, dryRun: false, mode: 'staged' }),
    undefined,
  )
  assert.equal(
    releaseWorkflowNudge({ ci: false, dryRun: true, mode: 'staged' }),
    undefined,
  )
  assert.equal(
    releaseWorkflowNudge({ ci: false, dryRun: false, mode: 'approve' }),
    undefined,
  )
  const nudge = releaseWorkflowNudge({
    ci: false,
    dryRun: false,
    mode: 'staged',
  })
  assert.match(nudge ?? '', /Running a real staged upload locally/)
  assert.match(nudge ?? '', /publish-npm\.yml/)
})

test('assertNpmResumeCandidateChannel allows stable or matching candidate channels and rejects mismatches', () => {
  assertNpmResumeCandidateChannel('1.2.3', 'latest')
  assertNpmResumeCandidateChannel('1.2.3-beta.1', 'beta')
  assertNpmResumeCandidateChannel('1.2.3-beta.1', 'next')
  assert.throws(
    () => assertNpmResumeCandidateChannel('1.2.3-beta.1', 'latest'),
    /Reserved release candidate 1\.2\.3-beta\.1 cannot stage under latest\./,
  )
})

test('resolvePublishInvocation validates approval source, release targets, resume, and nightly conflicts', async () => {
  resetState()
  const prevExitCode = process.exitCode
  try {
    // Invalid approval source in staged mode
    process.exitCode = undefined
    assert.equal(
      resolvePublishInvocation({ args: ['--source-sha', VALID_SHA] }),
      undefined,
    )
    assert.equal(process.exitCode, 1)
    assert.match(
      mockState.logs.at(-1)?.message ?? '',
      /Invalid npm approval source/,
    )

    // Invalid approval source with bad publish-run-id
    process.exitCode = undefined
    assert.equal(
      resolvePublishInvocation({
        args: ['--approve', '--source-sha', VALID_SHA, '--publish-run-id', '0'],
      }),
      undefined,
    )
    assert.equal(process.exitCode, 1)

    // Invalid release-as target
    process.exitCode = undefined
    assert.equal(
      resolvePublishInvocation({ args: ['--release-as', 'bogus'] }),
      undefined,
    )
    assert.equal(process.exitCode, 1)
    assert.match(
      mockState.logs.at(-1)?.message ?? '',
      /Invalid --release-as target/,
    )

    // Disallowed candidate channel
    process.exitCode = undefined
    assert.equal(
      resolvePublishInvocation({
        args: ['--release-as', '1.2.3-rc.1', '--tag', 'latest'],
      }),
      undefined,
    )
    assert.equal(process.exitCode, 1)
    assert.match(
      mockState.logs.at(-1)?.message ?? '',
      /Release candidate 1\.2\.3-rc\.1 cannot use --tag latest/,
    )

    // release-as in approve mode
    process.exitCode = undefined
    assert.equal(
      resolvePublishInvocation({
        args: ['--approve', '--release-as', 'patch'],
      }),
      undefined,
    )
    assert.equal(process.exitCode, 1)
    assert.match(
      mockState.logs.at(-1)?.message ?? '',
      /--release-as is only valid in staged publish mode/,
    )

    // resume-publish conflicts with release-as or approve mode
    process.exitCode = undefined
    assert.equal(
      resolvePublishInvocation({
        args: ['--resume-publish', '--release-as', 'patch'],
      }),
      undefined,
    )
    assert.equal(process.exitCode, 1)
    assert.match(
      mockState.logs.at(-1)?.message ?? '',
      /--resume-publish is only valid/,
    )

    process.exitCode = undefined
    assert.equal(
      resolvePublishInvocation({ args: ['--approve', '--resume-publish'] }),
      undefined,
    )
    assert.equal(process.exitCode, 1)

    // nightly-version conflicts
    process.exitCode = undefined
    assert.equal(
      resolvePublishInvocation({
        args: ['--nightly-version', '1.2.3-nightly.1', '--tag', 'latest'],
      }),
      undefined,
    )
    assert.equal(process.exitCode, 1)
    assert.match(
      mockState.logs.at(-1)?.message ?? '',
      /Nightly version requires staged mode and --tag nightly/,
    )

    // Valid staged nightly invocation emits local nudge
    mockState.logs.length = 0
    process.exitCode = undefined
    const nightly = resolvePublishInvocation({
      args: ['--nightly-version', '1.2.3-nightly.1', '--tag', 'nightly'],
    })
    assert.deepEqual(nightly, {
      distTag: 'nightly',
      dryRun: false,
      mode: 'staged',
      nightlyVersion: '1.2.3-nightly.1',
      releaseAs: undefined,
      resumePublish: false,
      sourceBinding: undefined,
      yes: false,
      otp: undefined,
    })
    assert.equal(mockState.logs.length, 1)
    assert.equal(mockState.logs[0]?.level, 'warn')

    // Valid approve invocation with bound source, empty otp treated as undefined
    mockState.ci = true
    mockState.logs.length = 0
    const approved = resolvePublishInvocation({
      args: [
        '--approve',
        '--dry-run',
        '--yes',
        '--otp',
        '',
        '--source-sha',
        VALID_SHA,
        '--publish-run-id',
        '42',
      ],
    })
    assert.deepEqual(approved, {
      distTag: 'latest',
      dryRun: true,
      mode: 'approve',
      nightlyVersion: undefined,
      releaseAs: undefined,
      resumePublish: false,
      sourceBinding: { sourceSha: VALID_SHA, publishRunId: 42 },
      yes: true,
      otp: undefined,
    })
    assert.equal(mockState.logs.length, 0)
  } finally {
    process.exitCode = prevExitCode
  }
})

test('main returns early when invocation fails validation', async () => {
  resetState()
  const { main } = mockState.runMainCalls[0]!
  await withArgv(['--release-as', 'invalid'], async () => {
    await main()
    assert.equal(process.exitCode, 1)
  })
  assert.equal(mockState.approveCalls.length, 0)
  assert.equal(mockState.bumpCalls.length, 0)
})

test('main runs approve mode with explicit OTP or NPM_CONFIG_OTP fallback', async () => {
  resetState()
  const { main } = mockState.runMainCalls[0]!

  await withArgv(['--approve', '--otp', '654321', '--yes'], async () => {
    await main()
  })
  assert.deepEqual(mockState.approveCalls, [
    {
      dryRun: false,
      otp: '654321',
      sourceBinding: undefined,
      yes: true,
    },
  ])

  mockState.approveCalls.length = 0
  await withEnv({ NPM_CONFIG_OTP: '987654' }, () =>
    withArgv(
      [
        '--approve',
        '--dry-run',
        '--source-sha',
        VALID_SHA,
        '--publish-run-id',
        '77',
      ],
      async () => {
        await main()
      },
    ),
  )
  assert.deepEqual(mockState.approveCalls, [
    {
      dryRun: true,
      otp: '987654',
      sourceBinding: { sourceSha: VALID_SHA, publishRunId: 77 },
      yes: false,
    },
  ])
})

test('main staged dry-run skips release record store and reservation when bump returns undefined', async () => {
  resetState()
  mockState.ci = true
  mockState.bumpResult = undefined
  const { main } = mockState.runMainCalls[0]!

  await withArgv(['--dry-run', '--release-as', 'patch'], async () => {
    await main()
  })

  assert.equal(mockState.recordStoreCalls, 0)
  assert.deepEqual(mockState.bumpCalls, [
    {
      dryRun: true,
      nightlyVersion: undefined,
      releaseAs: 'patch',
      resumePublish: false,
    },
  ])
  assert.equal(mockState.reserveCalls.length, 0)
  assert.equal(mockState.stagedCalls.length, 1)
  assert.equal(mockState.stagedCalls[0]?.distTag, 'latest')
  assert.equal(mockState.stagedCalls[0]?.options['dryRun'], true)
  assert.equal(mockState.stagedCalls[0]?.options['tarballs'], undefined)
})

test('main staged mode wraps record store failure and checks bump failures and PR handoff', async () => {
  resetState()
  mockState.ci = true
  const { main } = mockState.runMainCalls[0]!

  mockState.recordStoreError = new Error('ledger missing')
  await assert.rejects(
    () => withArgv([], main),
    /Release ledger verification failed before version reservation\..*ledger missing/,
  )

  mockState.recordStoreError = undefined
  mockState.bumpResult = undefined
  await assert.rejects(
    () => withArgv([], main),
    /Release reservation failed in npm-publish: no signed bump commit/,
  )

  mockState.bumpResult = {
    pullRequestUrl: 'https://github.com/org/repo/pull/9',
  }
  await withArgv([], main)
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /merge the release reservation PR.*pull\/9/,
  )
  assert.equal(mockState.stagedCalls.length, 0)

  // Declared workflow requires --resume-publish on non-dry-run
  mockState.workflowPath = '.github/workflows/build.yml'
  mockState.bumpResult = { sha: VALID_SHA }
  await assert.rejects(
    () => withArgv([], main),
    /Declared npm artifacts require a merged reservation and --resume-publish\./,
  )
})

test('main staged resume-publish prepares artifact, reserves tarballs, passes env to evidence recorder, and cleans up', async () => {
  resetState()
  mockState.ci = true
  mockState.workflowPath = '.github/workflows/build.yml'
  mockState.reservedSource = { version: '2.0.0-beta.1' }
  mockState.bumpResult = { sha: VALID_SHA }

  let artifactCleanedUp = false
  const packTarball = async () => '/tmp/pack.tgz'
  mockState.preparedArtifact = {
    selected: {
      artifactId: 11,
      runId: 22,
      runAttempt: 1,
      qualificationRunAttempt: 2,
      sourceSha: VALID_SHA,
    },
    packTarball,
    cleanup: async () => {
      artifactCleanedUp = true
    },
  } as unknown as PreparedNpmReleaseArtifact

  mockState.reservationResult = {
    tarballs: ['/tmp/pkg.tgz'],
    cleanup: () => {
      mockState.reservationCleanupCount += 1
    },
  }

  const { main } = mockState.runMainCalls[0]!
  await withEnv(
    {
      GITHUB_ACTIONS: 'true',
      GITHUB_REF: 'refs/heads/main',
      GITHUB_REPOSITORY: 'vowen/vowen',
      GITHUB_RUN_ID: '22',
      GITHUB_RUN_ATTEMPT: '1',
      DEFAULT_BRANCH: 'main',
      PUBLISH_TASK_NAME: 'publish:npm',
    },
    () => withArgv(['--resume-publish', '--tag', 'beta'], main),
  )

  assert.deepEqual(mockState.prepareArtifactCalls, [
    '.github/workflows/build.yml',
  ])
  assert.equal(mockState.withVerifiedCalls.length, 1)
  assert.equal(artifactCleanedUp, true)
  assert.equal(mockState.reservationCleanupCount, 1)
  assert.deepEqual(mockState.reserveCalls, [
    { sha: VALID_SHA, options: { packTarball } },
  ])
  assert.equal(mockState.stagedCalls.length, 1)
  assert.equal(mockState.stagedCalls[0]?.distTag, 'beta')
  assert.deepEqual(mockState.stagedCalls[0]?.options['tarballs'], [
    '/tmp/pkg.tgz',
  ])
  assert.deepEqual(mockState.evidenceRecorderCalls[0], {
    cwd: TEST_ROOT,
    dryRun: false,
    sourceSha: VALID_SHA,
    releaseArtifact: {
      artifactId: 11,
      runId: 22,
      runAttempt: 1,
      qualificationRunAttempt: 2,
    },
    env: {
      GITHUB_ACTIONS: 'true',
      GITHUB_REF: 'refs/heads/main',
      GITHUB_REPOSITORY: 'vowen/vowen',
      GITHUB_RUN_ID: '22',
      GITHUB_RUN_ATTEMPT: '1',
      DEFAULT_BRANCH: 'main',
      PUBLISH_TASK_NAME: 'publish:npm',
    },
  })
})

test('main staged resume-publish detects source mismatch and cleans up on staging failure', async () => {
  resetState()
  mockState.ci = true
  mockState.workflowPath = '.github/workflows/build.yml'
  mockState.reservedSource = { version: '2.0.0' }

  let artifactCleanupCount = 0
  mockState.preparedArtifact = {
    selected: {
      artifactId: 11,
      runId: 22,
      runAttempt: 1,
      qualificationRunAttempt: 2,
      sourceSha: VALID_SHA,
    },
    packTarball: async () => '/tmp/pack.tgz',
    cleanup: async () => {
      artifactCleanupCount += 1
    },
  } as unknown as PreparedNpmReleaseArtifact

  const { main } = mockState.runMainCalls[0]!

  // Source SHA mismatch after artifact verification
  mockState.bumpResult = { sha: OTHER_SHA }
  await assert.rejects(
    () => withArgv(['--resume-publish'], main),
    /Reserved npm source changed after artifact verification\./,
  )
  assert.equal(artifactCleanupCount, 1)

  // Reservation cleanup still runs when runStaged throws
  mockState.bumpResult = { sha: VALID_SHA }
  mockState.reservationResult = {
    tarballs: ['/tmp/pkg.tgz'],
    cleanup: () => {
      mockState.reservationCleanupCount += 1
    },
  }
  mockState.runStagedImpl = async () => {
    throw new Error('stage upload failed')
  }
  await assert.rejects(
    () => withArgv(['--resume-publish'], main),
    /stage upload failed/,
  )
  assert.equal(artifactCleanupCount, 2)
  assert.equal(mockState.reservationCleanupCount, 1)
})

test('CLI entrypoint responds to --describe --json via child process without side effects', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-run-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const hookPath = path.join(dir, 'hooks.mjs')
  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context)
    if (resolved.url.endsWith('/.vowen/scripts/registry/npm/approve.mts')) {
      return { shortCircuit: true, url: 'mock:child-approve' }
    }
    return resolved
  },
  load(url, context, nextLoad) {
    if (url === 'mock:child-approve') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export async function runApprove() { throw new Error("unexpected runApprove") }',
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  const result = spawnSync(
    process.execPath,
    [
      '--import',
      pathToFileURL(hookPath).href,
      TARGET_PATH,
      '--describe',
      '--json',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(result.status, 0, result.stderr)
  const manifest = JSON.parse(result.stdout) as {
    description?: string
    name?: string
  }
  assert.equal(manifest.name, 'run-cli.mts')
  assert.equal(
    manifest.description,
    'reserves a version tag and stages packages for the publish coordinator',
  )

  const helpResult = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(hookPath).href, TARGET_PATH, '--help'],
    { encoding: 'utf8' },
  )
  assert.equal(helpResult.status, 0, helpResult.stderr)
  assert.match(helpResult.stdout, /Usage: pnpm run publish:npm/)
})
