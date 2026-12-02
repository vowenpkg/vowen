import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ScanCiConfig } from '../../../../../.vowen/scripts/npm/scan/staged.mts'
import type { ReleaseRecordSnapshot } from '../../../../../.vowen/scripts/release/record/github.mts'
import type {
  ReleaseIdentity,
  ReleaseRecord,
} from '../../../../../.vowen/scripts/release/record/model.mts'

const MOCK_KEY = Symbol.for('vowen.test.npmScanArtifactMocks')

interface ArtifactMockState {
  readArtifactCalls: number
  readArtifactResult: unknown
  readRecordCalls: ReleaseIdentity[]
  readRecordResult: ReleaseRecordSnapshot | undefined
}

const mockState: ArtifactMockState = {
  readArtifactCalls: 0,
  readArtifactResult: undefined,
  readRecordCalls: [],
  readRecordResult: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const resolveUrl = (relativePath: string) =>
  pathToFileURL(fileURLToPath(new URL(relativePath, import.meta.url))).href

const ARTIFACT_URL = resolveUrl(
  '../../../../../.vowen/scripts/npm/scan/artifact.mts',
)
const RECORD_NPM_URL = resolveUrl(
  '../../../../../.vowen/scripts/release/record/npm.mts',
)
const VERIFY_URL = resolveUrl(
  '../../../../../.vowen/scripts/npm/publish/artifact/verify.mts',
)

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:scan-artifact-record-npm') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmScanArtifactMocks')]
          export async function npmReleaseRecordStore() {
            return {
              async read(identity) {
                state.readRecordCalls.push(identity)
                return state.readRecordResult
              },
            }
          }
        `,
      }
    }
    if (url === 'mock:scan-artifact-verify') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmScanArtifactMocks')]
          export async function readNpmReleaseArtifact() {
            state.readArtifactCalls += 1
            return state.readArtifactResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === ARTIFACT_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === RECORD_NPM_URL) {
        return { shortCircuit: true, url: 'mock:scan-artifact-record-npm' }
      }
      if (resolved.url === VERIFY_URL) {
        return { shortCircuit: true, url: 'mock:scan-artifact-verify' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const { prepareNpmScanArtifactFallback } =
  await import('../../../../../.vowen/scripts/npm/scan/artifact.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

const WORKFLOW_PATH = '.github/workflows/release.yml'
const SOURCE_SHA = 'a'.repeat(40)
const STAGE_SHA1 = 'b'.repeat(40)
const STAGE_ID = '11111111-1111-4111-8111-111111111111'
const DISPATCH_ID = '22222222-2222-4222-8222-222222222222'
const TEAM_ID = 'TEAM123456'

const BASE_CONFIG: ScanCiConfig = {
  currentRunAttempt: 1,
  currentRunId: 500,
  originalPublishRunId: 400,
  packageName: 'vowen',
  packageVersion: '1.2.3',
  repository: 'vowen-org/vowen',
  sourceSha: SOURCE_SHA,
  stageId: STAGE_ID,
  stageSha1: STAGE_SHA1,
}

function makeRecord(overrides: Partial<ReleaseRecord> = {}): ReleaseRecord {
  return {
    schemaVersion: 1,
    registry: 'npm',
    name: BASE_CONFIG.packageName,
    version: BASE_CONFIG.packageVersion,
    sourceSha: BASE_CONFIG.sourceSha,
    revision: 'rev-2',
    previousRevision: 'rev-1',
    state: 'staged',
    operation: 'op-1',
    stageId: STAGE_ID,
    integrity: `sha1-${STAGE_SHA1}`,
    updatedAt: '2026-01-01T00:00:00.000Z',
    artifactProducer: {
      workflowPath: WORKFLOW_PATH,
      dispatchId: DISPATCH_ID,
      runId: 77,
      qualificationRunAttempt: 2,
      artifactId: 88,
      runAttempt: 1,
    },
    ...overrides,
  }
}

function makeSnapshot(
  record: ReleaseRecord = makeRecord(),
): ReleaseRecordSnapshot {
  return {
    path: 'releases/mock.json',
    sha: 'c'.repeat(40),
    record,
  }
}

function makeVerifiedArtifact(bytes: Buffer = Buffer.from('tarball-bytes')) {
  const packageSha256 = crypto.createHash('sha256').update(bytes).digest('hex')
  return {
    packageBytes: bytes,
    verifierBytes: Buffer.from('verifier'),
    receipt: {
      runId: 77,
      runAttempt: 1,
      sourceSha: SOURCE_SHA,
      packageSha256,
      verifierSha256: 'd'.repeat(64),
      darwinSigning: [],
    },
  }
}

test('prepareNpmScanArtifactFallback returns undefined when artifact workflow is unconfigured', async t => {
  const emptyDir = mkdtempSync(path.join(os.tmpdir(), 'npm-scan-artifact-'))
  t.after(() => rmSync(emptyDir, { recursive: true, force: true }))

  assert.equal(
    await prepareNpmScanArtifactFallback(BASE_CONFIG, { cwd: emptyDir }),
    undefined,
  )
  assert.equal(
    await prepareNpmScanArtifactFallback(BASE_CONFIG, {
      readWorkflow: () => undefined,
    }),
    undefined,
  )
})

test('prepareNpmScanArtifactFallback prepares fallback artifact with default store, team ID, and prepare', async t => {
  const previousTeamId = process.env['APPLE_TEAM_ID']
  process.env['APPLE_TEAM_ID'] = TEAM_ID
  t.after(() => {
    if (previousTeamId === undefined) {
      delete process.env['APPLE_TEAM_ID']
    } else {
      process.env['APPLE_TEAM_ID'] = previousTeamId
    }
  })

  const bytes = Buffer.from('fallback-tgz')
  mockState.readRecordCalls.length = 0
  mockState.readRecordResult = makeSnapshot(makeRecord({ stageId: undefined }))
  mockState.readArtifactCalls = 0
  mockState.readArtifactResult = makeVerifiedArtifact(bytes)

  const prepared = await prepareNpmScanArtifactFallback(BASE_CONFIG, {
    readWorkflow: () => WORKFLOW_PATH,
  })
  assert.ok(prepared)
  t.after(async () => {
    await prepared.cleanup()
  })

  assert.equal(mockState.readRecordCalls.length, 1)
  assert.deepEqual(mockState.readRecordCalls[0], {
    registry: 'npm',
    name: BASE_CONFIG.packageName,
    version: BASE_CONFIG.packageVersion,
    sourceSha: BASE_CONFIG.sourceSha,
  })
  assert.equal(mockState.readArtifactCalls, 1)
  const tarballPath = await prepared.packTarball(
    BASE_CONFIG.packageName,
    BASE_CONFIG.packageVersion,
  )
  assert.ok(tarballPath)
  assert.deepEqual(readFileSync(tarballPath), bytes)
})

test('prepareNpmScanArtifactFallback rejects missing or mismatched release records and producers', async () => {
  await assert.rejects(
    () =>
      prepareNpmScanArtifactFallback(BASE_CONFIG, {
        readWorkflow: () => WORKFLOW_PATH,
        readRecord: async () => undefined,
      }),
    /Recorded signed npm artifact is required for scan fallback\./,
  )

  await assert.rejects(
    () =>
      prepareNpmScanArtifactFallback(BASE_CONFIG, {
        readWorkflow: () => WORKFLOW_PATH,
        readRecord: async () =>
          makeSnapshot(makeRecord({ integrity: `sha1-${'e'.repeat(40)}` })),
      }),
    /Recorded signed npm artifact does not match the staged package identity\./,
  )

  await assert.rejects(
    () =>
      prepareNpmScanArtifactFallback(BASE_CONFIG, {
        readWorkflow: () => WORKFLOW_PATH,
        readRecord: async () =>
          makeSnapshot(
            makeRecord({ stageId: '99999999-9999-4999-8999-999999999999' }),
          ),
      }),
    /Recorded signed npm artifact does not match the staged package identity\./,
  )

  await assert.rejects(
    () =>
      prepareNpmScanArtifactFallback(BASE_CONFIG, {
        appleTeamId: TEAM_ID,
        readWorkflow: () => WORKFLOW_PATH,
        readRecord: async () =>
          makeSnapshot(makeRecord({ artifactProducer: undefined })),
      }),
    /Release artifact producer must be an object\./,
  )

  for (const producer of [
    {
      workflowPath: '.github/workflows/other.yml',
      dispatchId: DISPATCH_ID,
      runId: 77,
      qualificationRunAttempt: 2,
      artifactId: 88,
      runAttempt: 1,
    },
    {
      workflowPath: WORKFLOW_PATH,
      dispatchId: DISPATCH_ID,
      runId: 77,
    },
  ]) {
    await assert.rejects(
      () =>
        prepareNpmScanArtifactFallback(BASE_CONFIG, {
          appleTeamId: TEAM_ID,
          readWorkflow: () => WORKFLOW_PATH,
          readRecord: async () =>
            makeSnapshot(makeRecord({ artifactProducer: producer })),
        }),
      /Recorded signed npm artifact is incomplete or uses another workflow\./,
    )
  }
})

test('prepareNpmScanArtifactFallback rejects selection identity drift inside prepare callback', async () => {
  const baseExpected = {
    repository: BASE_CONFIG.repository,
    sourceSha: BASE_CONFIG.sourceSha,
    workflowPath: WORKFLOW_PATH,
    runId: 77,
    qualificationRunAttempt: 2,
    packageName: BASE_CONFIG.packageName,
    packageVersion: BASE_CONFIG.packageVersion,
    appleTeamId: TEAM_ID,
  }

  for (const mutation of [
    { repository: 'other/repo' },
    { sourceSha: 'f'.repeat(40) },
    { workflowPath: '.github/workflows/other.yml' },
    { runId: 999 },
    { qualificationRunAttempt: 99 },
    { packageName: 'other-pkg' },
    { packageVersion: '9.9.9' },
    { appleTeamId: 'OTHER00000' },
  ]) {
    await assert.rejects(
      () =>
        prepareNpmScanArtifactFallback(BASE_CONFIG, {
          appleTeamId: TEAM_ID,
          readWorkflow: () => WORKFLOW_PATH,
          readRecord: async () => makeSnapshot(),
          readArtifact: async () => makeVerifiedArtifact(),
          prepare: async (_expected, options) => {
            await options?.selectArtifact?.({
              ...baseExpected,
              ...mutation,
            })
            throw new Error('unreachable')
          },
        }),
      /Recorded signed npm artifact identity changed\./,
    )
  }
})
