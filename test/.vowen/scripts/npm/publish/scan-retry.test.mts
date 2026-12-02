import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  readNpmPublishJournal,
  writeNpmPublishJournal,
} from '../../../../../.vowen/scripts/npm/publish/journal.mts'
import type { NpmPublishJournal } from '../../../../../.vowen/scripts/npm/publish/journal.mts'
import { NpmPublishRetryError } from '../../../../../.vowen/scripts/npm/publish/retry.mts'
import { NPM_SCAN_MAX_RERUNS } from '../../../../../.vowen/scripts/npm/publish/retry-state.mts'
import {
  hasNpmScanStageIdentity,
  observeNpmScanRerun,
  readNpmScanRerunJournal,
  readVerifiedNpmScanRun,
  reconcileNpmScanRerun,
  retryTransientNpmScanRun,
} from '../../../../../.vowen/scripts/npm/publish/scan-retry.mts'
import type { NpmScanRerunConfig } from '../../../../../.vowen/scripts/npm/publish/scan-retry.mts'
import type { requestGithubDispatchApi } from '../../../../../.vowen/scripts/registry/github-dispatch.mts'

const COORDINATOR_ID = '11111111-1111-4111-8111-111111111111'
const SCAN_COORDINATOR_ID = '22222222-2222-4222-8222-222222222222'
const STAGE_ID = '33333333-3333-4333-8333-333333333333'
const SPEC_HASH = 'a'.repeat(64)
const SCAN_SPEC_HASH = 'b'.repeat(64)
const SOURCE_SHA = 'c'.repeat(40)
const STAGE_SHA1 = 'd'.repeat(40)
const STAGE_SHA512 = `${'A'.repeat(86)}==`
const HEAD_SHA = 'e'.repeat(40)
const OTHER_HEAD_SHA = 'f'.repeat(40)
const RUN_ID = 901
const RUN_TITLE = `publish: npm (${SCAN_COORDINATOR_ID})`

function makeJournal(
  overrides: Partial<NpmPublishJournal> = {},
): NpmPublishJournal {
  return {
    schemaVersion: 1,
    repository: 'owner/repo',
    taskName: 'publish-npm',
    coordinatorId: COORDINATOR_ID,
    specHash: SPEC_HASH,
    ref: 'refs/heads/main',
    baselineRunIds: [10],
    distTag: 'latest',
    stageId: STAGE_ID,
    stageSha1: STAGE_SHA1,
    stageSha512: STAGE_SHA512,
    sourceSha: SOURCE_SHA,
    scanRunId: RUN_ID,
    scanRunAttempt: 1,
    scanCoordinatorId: SCAN_COORDINATOR_ID,
    scanSpecHash: SCAN_SPEC_HASH,
    ...overrides,
  }
}

function makeRunPayload(overrides: Record<string, unknown> = {}) {
  return {
    id: RUN_ID,
    display_title: RUN_TITLE,
    event: 'workflow_dispatch',
    head_sha: HEAD_SHA,
    path: '.github/workflows/publish-npm.yml@refs/heads/main',
    repository: { full_name: 'owner/repo' },
    head_repository: { full_name: 'owner/repo' },
    run_attempt: 1,
    status: 'completed',
    conclusion: 'timed_out',
    ...overrides,
  }
}

function makeConfig(
  cwd: string,
  overrides: Partial<NpmScanRerunConfig> = {},
): NpmScanRerunConfig {
  return {
    cwd,
    runId: RUN_ID,
    title: RUN_TITLE,
    headSha: HEAD_SHA,
    now: () => 1_700_000_000_000,
    ...overrides,
  }
}

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-scan-retry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('hasNpmScanStageIdentity checks sourceSha, stageId, and stageSha1', () => {
  assert.equal(hasNpmScanStageIdentity(makeJournal()), true)
  assert.equal(
    hasNpmScanStageIdentity(makeJournal({ sourceSha: undefined })),
    false,
  )
  assert.equal(
    hasNpmScanStageIdentity(makeJournal({ sourceSha: 'bad' })),
    false,
  )
  assert.equal(
    hasNpmScanStageIdentity(makeJournal({ stageId: undefined })),
    false,
  )
  assert.equal(
    hasNpmScanStageIdentity(makeJournal({ stageSha1: undefined })),
    false,
  )
  assert.equal(
    hasNpmScanStageIdentity(makeJournal({ stageSha1: 'bad' })),
    false,
  )
})

test('readNpmScanRerunJournal validates journal identity and intent identity', t => {
  const dir = createTempDir(t)

  // Missing journal on disk.
  assert.throws(
    () => readNpmScanRerunJournal(makeConfig(dir)),
    (error: unknown) =>
      error instanceof NpmPublishRetryError &&
      error.code === 'NPM_SCAN_RERUN_IDENTITY' &&
      !error.retryable,
  )

  writeNpmPublishJournal(dir, makeJournal())
  assert.equal(readNpmScanRerunJournal(makeConfig(dir)).scanRunId, RUN_ID)

  // Config mismatches.
  for (const configOverride of [
    { runId: 999 },
    { runId: 0 },
    { title: 'wrong-title' },
    { headSha: 'not-a-sha' },
  ] satisfies Array<Partial<NpmScanRerunConfig>>) {
    assert.throws(
      () => readNpmScanRerunJournal(makeConfig(dir, configOverride)),
      (error: unknown) =>
        error instanceof NpmPublishRetryError &&
        error.code === 'NPM_SCAN_RERUN_IDENTITY',
    )
  }

  // Journal field mismatches.
  for (const journalOverride of [
    { sourceSha: undefined },
    { scanSpecHash: undefined },
    { approved: true },
  ] satisfies Array<Partial<NpmPublishJournal>>) {
    writeNpmPublishJournal(dir, makeJournal(journalOverride))
    assert.throws(
      () => readNpmScanRerunJournal(makeConfig(dir)),
      (error: unknown) =>
        error instanceof NpmPublishRetryError &&
        error.code === 'NPM_SCAN_RERUN_IDENTITY',
    )
  }

  // Intent headSha mismatch.
  writeNpmPublishJournal(
    dir,
    makeJournal({
      scanRerunCount: 1,
      scanRerunIntent: {
        runId: RUN_ID,
        fromAttempt: 1,
        requestedAt: 1000,
        headSha: OTHER_HEAD_SHA,
      },
    }),
  )
  assert.throws(
    () => readNpmScanRerunJournal(makeConfig(dir)),
    (error: unknown) =>
      error instanceof NpmPublishRetryError &&
      error.code === 'NPM_SCAN_RERUN_INTENT_IDENTITY' &&
      !error.retryable,
  )
})

test('readVerifiedNpmScanRun validates GitHub API response and returns run state', async t => {
  const dir = createTempDir(t)
  const journal = makeJournal()
  const calls: Array<{ endpoint: string; options: unknown }> = []

  const request: typeof requestGithubDispatchApi = async (
    endpoint,
    options,
  ) => {
    calls.push({ endpoint, options })
    return Buffer.from(JSON.stringify(makeRunPayload()), 'utf8')
  }

  const state = await readVerifiedNpmScanRun(
    makeConfig(dir, { request }),
    journal,
  )
  assert.deepEqual(state, {
    attempt: 1,
    conclusion: 'timed_out',
    status: 'completed',
  })
  assert.deepEqual(calls, [
    {
      endpoint: `repos/owner/repo/actions/runs/${RUN_ID}`,
      options: { deadlineMs: 1_700_000_060_000 },
    },
  ])

  const stateDefaultNow = await readVerifiedNpmScanRun(
    makeConfig(dir, { now: undefined, request }),
    journal,
  )
  assert.equal(stateDefaultNow.attempt, 1)

  for (const badPayload of [
    null,
    [],
    makeRunPayload({ id: 999 }),
    makeRunPayload({ display_title: 'other' }),
    makeRunPayload({ event: 'push' }),
    makeRunPayload({ head_sha: OTHER_HEAD_SHA }),
    makeRunPayload({ path: 123 }),
    makeRunPayload({ path: '.github/workflows/other.yml' }),
    makeRunPayload({ repository: null }),
    makeRunPayload({ repository: { full_name: 'other/repo' } }),
    makeRunPayload({ head_repository: null }),
    makeRunPayload({ head_repository: { full_name: 'other/repo' } }),
    makeRunPayload({ run_attempt: 0 }),
  ]) {
    const badRequest: typeof requestGithubDispatchApi = async () =>
      Buffer.from(JSON.stringify(badPayload), 'utf8')
    await assert.rejects(
      readVerifiedNpmScanRun(makeConfig(dir, { request: badRequest }), journal),
      (error: unknown) =>
        error instanceof NpmPublishRetryError &&
        error.code === 'NPM_SCAN_RERUN_RUN_IDENTITY' &&
        !error.retryable,
    )
  }
})

test('observeNpmScanRerun handles missing intent, regressed attempt, unchanged attempt, and advanced attempt', async t => {
  const dir = createTempDir(t)

  // No intent -> immediately observed without API calls.
  writeNpmPublishJournal(dir, makeJournal())
  const noCallRequest: typeof requestGithubDispatchApi = async () => {
    throw new Error('should not be called')
  }
  const obsNoIntent = await observeNpmScanRerun(
    makeConfig(dir, { request: noCallRequest }),
  )
  assert.deepEqual(obsNoIntent, { __proto__: null, value: undefined })

  // With intent fromAttempt: 2
  writeNpmPublishJournal(
    dir,
    makeJournal({
      scanRerunCount: 1,
      scanRerunIntent: {
        runId: RUN_ID,
        fromAttempt: 2,
        requestedAt: 1000,
        headSha: HEAD_SHA,
      },
    }),
  )

  // Regressed attempt (1 < 2)
  await assert.rejects(
    observeNpmScanRerun(
      makeConfig(dir, {
        request: async () =>
          Buffer.from(JSON.stringify(makeRunPayload({ run_attempt: 1 }))),
      }),
    ),
    (error: unknown) =>
      error instanceof NpmPublishRetryError &&
      error.code === 'NPM_SCAN_RERUN_ATTEMPT_REGRESSED' &&
      !error.retryable,
  )

  // Same attempt (2 === 2) -> undefined
  const obsSame = await observeNpmScanRerun(
    makeConfig(dir, {
      request: async () =>
        Buffer.from(JSON.stringify(makeRunPayload({ run_attempt: 2 }))),
    }),
  )
  assert.equal(obsSame, undefined)

  // Advanced attempt (3 > 2) -> clears scanRerunIntent and returns observed
  const obsAdvanced = await observeNpmScanRerun(
    makeConfig(dir, {
      request: async () =>
        Buffer.from(JSON.stringify(makeRunPayload({ run_attempt: 3 }))),
    }),
  )
  assert.deepEqual(obsAdvanced, { __proto__: null, value: undefined })
  assert.equal(readNpmPublishJournal(dir)?.scanRerunIntent, undefined)
})

test('reconcileNpmScanRerun retries until observed and invokes reconcile when exhausted', async t => {
  const dir = createTempDir(t)

  // Exhausted state hits the reconcile option directly without delay.
  writeNpmPublishJournal(
    dir,
    makeJournal({
      scanRerunCount: 1,
      scanRerunIntent: {
        runId: RUN_ID,
        fromAttempt: 1,
        requestedAt: 1000,
        headSha: HEAD_SHA,
      },
      retries: {
        'scan-rerun-observe': {
          attempts: 6,
          nextRetryAt: 0,
          lastCode: 'NPM_SCAN_RERUN_NOT_OBSERVED',
          state: 'exhausted',
        },
      },
    }),
  )
  await reconcileNpmScanRerun(
    makeConfig(dir, {
      request: async () =>
        Buffer.from(JSON.stringify(makeRunPayload({ run_attempt: 2 }))),
    }),
  )
  assert.equal(readNpmPublishJournal(dir)?.scanRerunIntent, undefined)
  assert.equal(readNpmPublishJournal(dir)?.retries, undefined)

  // Normal path: first attempt sees attempt 1 (triggers NPM_SCAN_RERUN_NOT_OBSERVED),
  // second attempt sees attempt 2 (succeeds).
  writeNpmPublishJournal(
    dir,
    makeJournal({
      scanRerunCount: 1,
      scanRerunIntent: {
        runId: RUN_ID,
        fromAttempt: 1,
        requestedAt: 1000,
        headSha: HEAD_SHA,
      },
    }),
  )
  let calls = 0
  await reconcileNpmScanRerun(
    makeConfig(dir, {
      request: async () => {
        calls += 1
        return Buffer.from(
          JSON.stringify(makeRunPayload({ run_attempt: calls === 1 ? 1 : 2 })),
        )
      },
    }),
  )
  assert.equal(calls, 2)
  assert.equal(readNpmPublishJournal(dir)?.scanRerunIntent, undefined)
})

test('retryTransientNpmScanRun handles existing intent, non-transient states, and rerun limit', async t => {
  const dir = createTempDir(t)

  // 1. Existing scanRerunIntent delegates to reconcileNpmScanRerun.
  writeNpmPublishJournal(
    dir,
    makeJournal({
      scanRerunCount: 1,
      scanRerunIntent: {
        runId: RUN_ID,
        fromAttempt: 1,
        requestedAt: 1000,
        headSha: HEAD_SHA,
      },
    }),
  )
  assert.equal(
    await retryTransientNpmScanRun(
      makeConfig(dir, {
        request: async () =>
          Buffer.from(JSON.stringify(makeRunPayload({ run_attempt: 2 }))),
      }),
    ),
    true,
  )
  assert.equal(readNpmPublishJournal(dir)?.scanRerunIntent, undefined)

  // 2. Run not completed or completed with success -> returns true.
  writeNpmPublishJournal(dir, makeJournal())
  assert.equal(
    await retryTransientNpmScanRun(
      makeConfig(dir, {
        request: async () =>
          Buffer.from(
            JSON.stringify(
              makeRunPayload({ status: 'in_progress', conclusion: null }),
            ),
          ),
      }),
    ),
    true,
  )
  assert.equal(
    await retryTransientNpmScanRun(
      makeConfig(dir, {
        request: async () =>
          Buffer.from(
            JSON.stringify(
              makeRunPayload({ status: 'completed', conclusion: 'success' }),
            ),
          ),
      }),
    ),
    true,
  )

  // 3. Non-transient failure conclusion (e.g. 'failure') -> returns false.
  assert.equal(
    await retryTransientNpmScanRun(
      makeConfig(dir, {
        request: async () =>
          Buffer.from(
            JSON.stringify(
              makeRunPayload({ status: 'completed', conclusion: 'failure' }),
            ),
          ),
      }),
    ),
    false,
  )

  // 4. Exhausted scan-rerun-inspect retry state exercises the inspect reconcile callback.
  writeNpmPublishJournal(
    dir,
    makeJournal({
      retries: {
        'scan-rerun-inspect': {
          attempts: 6,
          nextRetryAt: 0,
          lastCode: 'ETIMEDOUT',
          state: 'exhausted',
        },
      },
    }),
  )
  assert.equal(
    await retryTransientNpmScanRun(
      makeConfig(dir, {
        request: async () =>
          Buffer.from(
            JSON.stringify(
              makeRunPayload({ status: 'completed', conclusion: 'success' }),
            ),
          ),
      }),
    ),
    true,
  )

  // 5. Rerun limit reached throws NPM_SCAN_RERUN_LIMIT.
  writeNpmPublishJournal(
    dir,
    makeJournal({ scanRerunCount: NPM_SCAN_MAX_RERUNS }),
  )
  await assert.rejects(
    retryTransientNpmScanRun(
      makeConfig(dir, {
        request: async () =>
          Buffer.from(
            JSON.stringify(
              makeRunPayload({ status: 'completed', conclusion: 'timed_out' }),
            ),
          ),
      }),
    ),
    (error: unknown) =>
      error instanceof NpmPublishRetryError &&
      error.code === 'NPM_SCAN_RERUN_LIMIT' &&
      !error.retryable,
  )
})

test('retryTransientNpmScanRun posts rerun and reconciles both on POST success and POST failure', async t => {
  const dir = createTempDir(t)

  // POST succeeds.
  writeNpmPublishJournal(dir, makeJournal())
  const requests1: Array<{ endpoint: string; options: unknown }> = []
  const okResult = await retryTransientNpmScanRun(
    makeConfig(dir, {
      request: async (endpoint, options) => {
        requests1.push({ endpoint, options })
        if (endpoint.endsWith('/rerun')) {
          return Buffer.from('')
        }
        const attempt = requests1.some(entry =>
          entry.endpoint.endsWith('/rerun'),
        )
          ? 2
          : 1
        return Buffer.from(
          JSON.stringify(
            makeRunPayload({
              run_attempt: attempt,
              status: 'completed',
              conclusion: 'startup_failure',
            }),
          ),
        )
      },
    }),
  )
  assert.equal(okResult, true)
  assert.equal(requests1.length, 3)
  assert.deepEqual(requests1[1], {
    endpoint: `repos/owner/repo/actions/runs/${RUN_ID}/rerun`,
    options: { method: 'POST' },
  })
  const afterOk = readNpmPublishJournal(dir)
  assert.equal(afterOk?.scanRerunCount, 1)
  assert.equal(afterOk?.scanRerunIntent, undefined)

  // POST rejects -> catch block still reconciles and returns true.
  writeNpmPublishJournal(dir, makeJournal({ scanRerunCount: 1 }))
  const requests2: string[] = []
  const errResult = await retryTransientNpmScanRun(
    makeConfig(dir, {
      request: async endpoint => {
        requests2.push(endpoint)
        if (endpoint.endsWith('/rerun')) {
          throw new Error('transient post error')
        }
        const attempt = requests2.some(item => item.endsWith('/rerun')) ? 2 : 1
        return Buffer.from(
          JSON.stringify(
            makeRunPayload({
              run_attempt: attempt,
              status: 'completed',
              conclusion: 'timed_out',
            }),
          ),
        )
      },
    }),
  )
  assert.equal(errResult, true)
  assert.equal(requests2.length, 3)
  const afterErr = readNpmPublishJournal(dir)
  assert.equal(afterErr?.scanRerunCount, 2)
  assert.equal(afterErr?.scanRerunIntent, undefined)
})
