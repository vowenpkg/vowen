import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  finalizeNpmPublishWithRetry,
  npmPublishedDigestsMatch,
  reconcileNpmPublishedFinalization,
} from '../../../../../.vowen/scripts/npm/publish/finalize-retry.mts'
import {
  readNpmPublishJournal,
  writeNpmPublishJournal,
} from '../../../../../.vowen/scripts/npm/publish/journal.mts'
import type { NpmPublishJournal } from '../../../../../.vowen/scripts/npm/publish/journal.mts'
import { NPM_PUBLISH_MAX_ATTEMPTS } from '../../../../../.vowen/scripts/npm/publish/retry-state.mts'

const VALID_COORDINATOR_ID = '11111111-1111-4111-8111-111111111111'
const VALID_STAGE_ID = '33333333-3333-4333-8333-333333333333'
const VALID_SPEC_HASH = 'a'.repeat(64)
const VALID_SHA1 = 'c'.repeat(40)
const VALID_SOURCE_SHA = 'd'.repeat(40)
const VALID_HEAD_SHA = 'e'.repeat(40)
const VALID_SHA512 = `${'A'.repeat(86)}==`
const REPOSITORY = 'owner/repo'
const PACKAGE_NAME = '@vowen/pkg'
const TARGET_VERSION = '1.2.3'
const RUN_ID = 4242

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-finalize-retry-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeJournal(
  overrides: Partial<NpmPublishJournal> = {},
): NpmPublishJournal {
  return {
    schemaVersion: 1,
    repository: REPOSITORY,
    taskName: 'publish-npm',
    coordinatorId: VALID_COORDINATOR_ID,
    specHash: VALID_SPEC_HASH,
    ref: 'refs/heads/main',
    baselineRunIds: [100],
    distTag: 'latest',
    dispatchRunId: RUN_ID,
    packageName: PACKAGE_NAME,
    targetVersion: TARGET_VERSION,
    stageId: VALID_STAGE_ID,
    stageSha1: VALID_SHA1,
    stageSha512: VALID_SHA512,
    sourceSha: VALID_SOURCE_SHA,
    approved: true,
    ...overrides,
  }
}

function makeCaptureMock(options: { runAttempt?: number; logStdout?: string }) {
  const runAttempt = options.runAttempt ?? 2
  return async (_command: string, args: readonly string[]) => {
    if (args[0] === 'api') {
      return {
        code: 0,
        stdout: JSON.stringify({
          id: RUN_ID,
          event: 'workflow_dispatch',
          status: 'completed',
          conclusion: 'success',
          run_attempt: runAttempt,
          head_sha: VALID_HEAD_SHA,
        }),
        stderr: '',
      }
    }
    return {
      code: 0,
      stdout: options.logStdout ?? '',
      stderr: '',
    }
  }
}

test('npmPublishedDigestsMatch checks shasum and sha512 integrity', () => {
  const stage = { sha1: VALID_SHA1, sha512: VALID_SHA512 }
  assert.equal(npmPublishedDigestsMatch(undefined, stage), false)
  assert.equal(
    npmPublishedDigestsMatch(
      { shasum: '0'.repeat(40), integrity: `sha512-${VALID_SHA512}` },
      stage,
    ),
    false,
  )
  assert.equal(
    npmPublishedDigestsMatch(
      { shasum: VALID_SHA1, integrity: 'sha512-wrong' },
      stage,
    ),
    false,
  )
  assert.equal(
    npmPublishedDigestsMatch(
      { shasum: VALID_SHA1, integrity: `sha512-${VALID_SHA512}` },
      stage,
    ),
    true,
  )
})

test('reconcileNpmPublishedFinalization validates continuation and early-exit states', async t => {
  const dir = makeTempDir(t)

  // Missing journal -> assertPublishContinuation throws
  await assert.rejects(
    reconcileNpmPublishedFinalization({
      cwd: dir,
      repository: REPOSITORY,
      runId: RUN_ID,
      packageName: PACKAGE_NAME,
    }),
    /Publish continuation does not match the persisted dispatch identity\./,
  )

  // Already published -> returns publishedResult (without deps provided)
  writeNpmPublishJournal(dir, makeJournal({ published: true }))
  const alreadyPublished = await reconcileNpmPublishedFinalization({
    cwd: dir,
    repository: REPOSITORY,
    runId: RUN_ID,
    packageName: PACKAGE_NAME,
  })
  assert.equal(alreadyPublished?.value.kind, 'published')

  // Missing required approval / stage / package match -> returns undefined
  for (const overrides of [
    { approved: false },
    { packageName: '@vowen/other' },
    {
      approved: false,
      sourceSha: undefined,
      stageSha512: undefined,
    },
  ]) {
    writeNpmPublishJournal(dir, makeJournal(overrides))
    assert.equal(
      await reconcileNpmPublishedFinalization({
        cwd: dir,
        repository: REPOSITORY,
        runId: RUN_ID,
        packageName: PACKAGE_NAME,
      }),
      undefined,
    )
  }
})

test('reconcileNpmPublishedFinalization returns undefined when evidence is not a stage or digests mismatch', async t => {
  const dir = makeTempDir(t)

  // Pending pull request evidence (evidence.kind !== 'stage')
  writeNpmPublishJournal(
    dir,
    makeJournal({ publishSourceRunAttempt: undefined }),
  )
  const pendingCapture = makeCaptureMock({
    runAttempt: 1,
    logStdout: `[publish:npm] merge the release reservation PR, then dispatch publish-npm.yml from the default branch with resume-publish=true: https://github.com/${REPOSITORY}/pull/77\n`,
  })
  assert.equal(
    await reconcileNpmPublishedFinalization({
      cwd: dir,
      repository: REPOSITORY,
      runId: RUN_ID,
      packageName: PACKAGE_NAME,
      deps: { capture: pendingCapture },
    }),
    undefined,
  )

  // Cached stage evidence with mismatched published digests
  writeNpmPublishJournal(dir, makeJournal({ publishSourceRunAttempt: 2 }))
  assert.equal(
    await reconcileNpmPublishedFinalization({
      cwd: dir,
      repository: REPOSITORY,
      runId: RUN_ID,
      packageName: PACKAGE_NAME,
      deps: {
        capture: makeCaptureMock({ runAttempt: 2 }),
        fetchVersionTrust: async () => ({
          [TARGET_VERSION]: { shasum: '0'.repeat(40), integrity: 'sha512-x' },
        }),
      },
    }),
    undefined,
  )
})

test('reconcileNpmPublishedFinalization reconciles and publishes when registry digests match', async t => {
  const dir = makeTempDir(t)
  writeNpmPublishJournal(dir, makeJournal({ publishSourceRunAttempt: 3 }))

  const calls: string[] = []
  const result = await reconcileNpmPublishedFinalization({
    cwd: dir,
    repository: REPOSITORY,
    runId: RUN_ID,
    packageName: PACKAGE_NAME,
    deps: {
      capture: makeCaptureMock({ runAttempt: 3 }),
      fetchVersionTrust: async () => ({
        [TARGET_VERSION]: {
          shasum: VALID_SHA1,
          integrity: `sha512-${VALID_SHA512}`,
        },
      }),
      authorizeRelease: async () => {
        calls.push('authorize')
      },
      isPublished: async () => {
        calls.push('isPublished')
        return true
      },
      verifyPublishedArtifact: async () => {
        calls.push('verifyPublishedArtifact')
        return { kind: 'verified' } as never
      },
      release: async () => {
        calls.push('release')
        return {
          at: new Date().toISOString(),
          detail: 'ok',
          dryRun: false,
          key: TARGET_VERSION,
          status: 'passed',
        }
      },
      recordPublished: async () => {
        calls.push('recordPublished')
      },
    },
  })

  assert.equal(result?.value.kind, 'published')
  assert.deepEqual(calls, [
    'authorize',
    'isPublished',
    'verifyPublishedArtifact',
    'release',
    'recordPublished',
  ])
  const updated = readNpmPublishJournal(dir)
  assert.equal(updated?.published, true)
  assert.equal(updated?.publishSourceRunAttempt, 3)
})

test('finalizeNpmPublishWithRetry delegates both execution and exhausted reconciliation', async t => {
  const dir = makeTempDir(t)

  // Normal execution path via finalizeNpmPublish
  writeNpmPublishJournal(dir, makeJournal({ published: true }))
  const direct = await finalizeNpmPublishWithRetry({
    cwd: dir,
    repository: REPOSITORY,
    runId: RUN_ID,
    packageName: PACKAGE_NAME,
  })
  assert.deepEqual(direct, { kind: 'published' })

  // Exhausted retry path triggers reconcile callback
  writeNpmPublishJournal(
    dir,
    makeJournal({
      published: false,
      publishSourceRunAttempt: 4,
      retries: {
        finalize: {
          attempts: NPM_PUBLISH_MAX_ATTEMPTS,
          nextRetryAt: 0,
          lastCode: 'NPM_REGISTRY_PENDING',
          state: 'exhausted',
        },
      },
    }),
  )
  const reconciled = await finalizeNpmPublishWithRetry({
    cwd: dir,
    repository: REPOSITORY,
    runId: RUN_ID,
    packageName: PACKAGE_NAME,
    deps: {
      capture: makeCaptureMock({ runAttempt: 4 }),
      fetchVersionTrust: async () => ({
        [TARGET_VERSION]: {
          shasum: VALID_SHA1,
          integrity: `sha512-${VALID_SHA512}`,
        },
      }),
      authorizeRelease: async () => {},
      isPublished: async () => true,
      verifyPublishedArtifact: async () => ({ kind: 'verified' }) as never,
      release: async () => ({
        at: new Date().toISOString(),
        detail: 'ok',
        dryRun: false,
        key: TARGET_VERSION,
        status: 'passed',
      }),
      recordPublished: async () => {},
    },
  })
  assert.equal(reconciled.kind, 'published')
  assert.equal(readNpmPublishJournal(dir)?.retries, undefined)
})
