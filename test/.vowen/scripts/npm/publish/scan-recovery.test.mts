import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  parseNpmPublishJournal,
  readNpmPublishJournal,
} from '../../../../../.vowen/scripts/npm/publish/journal.mts'
import type { NpmPublishJournal } from '../../../../../.vowen/scripts/npm/publish/journal.mts'
import { NPM_SCAN_MAX_RERUNS } from '../../../../../.vowen/scripts/npm/publish/retry-state.mts'
import {
  hasPriorNpmScanArtifacts,
  matchesPriorNpmScanRun,
  resetFailedNpmScanRun,
} from '../../../../../.vowen/scripts/npm/publish/scan-recovery.mts'
import type { runCapture } from '../../../../../.vowen/scripts/registry/shared.mts'

const COORDINATOR_ID = '11111111-1111-4111-8111-111111111111'
const SCAN_COORDINATOR_ID = '22222222-2222-4222-8222-222222222222'
const SPEC_HASH = 'a'.repeat(64)
const SCAN_SPEC_HASH = 'b'.repeat(64)
const STAGE_ID = '33333333-3333-4333-8333-333333333333'
const SHA1 = 'c'.repeat(40)
const SHA512 = `${'A'.repeat(86)}==`
const SOURCE_SHA = 'd'.repeat(40)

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
    stageSha1: SHA1,
    stageSha512: SHA512,
    sourceSha: SOURCE_SHA,
    scanRunId: 901,
    scanRunAttempt: 1,
    scanCoordinatorId: SCAN_COORDINATOR_ID,
    scanSpecHash: SCAN_SPEC_HASH,
    scanPublishRunId: 501,
    scanPolicyAlertCount: 0,
    ...overrides,
  }
}

function makeRunPayload(overrides: Record<string, unknown> = {}) {
  return {
    id: 901,
    display_title: `publish: npm (${SCAN_COORDINATOR_ID})`,
    event: 'workflow_dispatch',
    path: '.github/workflows/publish-npm.yml@refs/heads/main',
    repository: { full_name: 'owner/repo' },
    head_repository: { full_name: 'owner/repo' },
    status: 'completed',
    conclusion: 'failure',
    ...overrides,
  }
}

function createMockCapture(
  responses: Array<{ code: number; stdout: string }>,
): {
  calls: Array<{ cmd: string; args: string[]; cwd: string }>
  capture: typeof runCapture
} {
  const calls: Array<{ cmd: string; args: string[]; cwd: string }> = []
  let index = 0
  const capture: typeof runCapture = async (cmd, args, cwd) => {
    calls.push({ cmd, args, cwd })
    const reply = responses[index]
    index += 1
    assert.ok(reply, `Unexpected capture call #${index}: ${args.join(' ')}`)
    return { code: reply.code, stdout: reply.stdout, stderr: '' }
  }
  return { calls, capture }
}

test('matchesPriorNpmScanRun verifies workflow run identity fields', () => {
  const journal = makeJournal()
  assert.equal(matchesPriorNpmScanRun(makeRunPayload(), journal), true)
  assert.equal(
    matchesPriorNpmScanRun(
      makeRunPayload({ path: '.github/workflows/publish-npm.yml' }),
      journal,
    ),
    true,
  )

  for (const bad of [
    null,
    'str',
    [],
    makeRunPayload({ id: 999 }),
    makeRunPayload({ display_title: 'other' }),
    makeRunPayload({ event: 'push' }),
    makeRunPayload({ path: 123 }),
    makeRunPayload({ path: '.github/workflows/other.yml' }),
    makeRunPayload({ repository: null }),
    makeRunPayload({ repository: { full_name: 'other/repo' } }),
    makeRunPayload({ head_repository: null }),
    makeRunPayload({ head_repository: { full_name: 'other/repo' } }),
  ]) {
    assert.equal(matchesPriorNpmScanRun(bad, journal), false)
  }
})

test('hasPriorNpmScanArtifacts inspects artifact listing and validates payload', async () => {
  const endpoint = 'repos/owner/repo/actions/runs/901'

  const emptyMock = createMockCapture([
    { code: 0, stdout: JSON.stringify({ total_count: 0, artifacts: [] }) },
  ])
  assert.equal(
    await hasPriorNpmScanArtifacts(endpoint, emptyMock.capture, '/tmp'),
    false,
  )
  assert.deepEqual(emptyMock.calls, [
    {
      cmd: 'gh',
      args: ['api', `${endpoint}/artifacts?per_page=100`],
      cwd: '/tmp',
    },
  ])

  const nonEmptyMock = createMockCapture([
    {
      code: 0,
      stdout: JSON.stringify({ total_count: 1, artifacts: [{ id: 1 }] }),
    },
  ])
  assert.equal(
    await hasPriorNpmScanArtifacts(endpoint, nonEmptyMock.capture, '/tmp'),
    true,
  )

  const failMock = createMockCapture([{ code: 1, stdout: '' }])
  await assert.rejects(
    hasPriorNpmScanArtifacts(endpoint, failMock.capture, '/tmp'),
    /Could not inspect prior staged-byte scan artifacts\./u,
  )

  for (const incompletePayload of [
    null,
    [],
    { total_count: 0 },
    { total_count: 2, artifacts: [{ id: 1 }] },
  ]) {
    const incompleteMock = createMockCapture([
      { code: 0, stdout: JSON.stringify(incompletePayload) },
    ])
    await assert.rejects(
      hasPriorNpmScanArtifacts(endpoint, incompleteMock.capture, '/tmp'),
      /Prior staged-byte scan artifact listing is incomplete\./u,
    )
  }
})

test('resetFailedNpmScanRun returns early when scanRunId missing or journal already approved/published', async () => {
  const { calls, capture } = createMockCapture([])

  const noScanId = makeJournal({ scanRunId: undefined })
  assert.equal(await resetFailedNpmScanRun(noScanId, capture, '/tmp'), noScanId)

  const approved = makeJournal({ approved: true })
  assert.equal(await resetFailedNpmScanRun(approved, capture, '/tmp'), approved)

  const published = makeJournal({ approved: true, published: true })
  assert.equal(
    await resetFailedNpmScanRun(published, capture, '/tmp'),
    published,
  )

  assert.equal(calls.length, 0)
})

test('resetFailedNpmScanRun throws on failed run inspection or mismatched run identity', async () => {
  const journal = makeJournal()

  const failedCapture = createMockCapture([{ code: 1, stdout: '' }])
  await assert.rejects(
    resetFailedNpmScanRun(journal, failedCapture.capture, '/tmp'),
    /Could not inspect the prior staged-byte scan run\./u,
  )

  const mismatchCapture = createMockCapture([
    { code: 0, stdout: JSON.stringify(makeRunPayload({ id: 9999 })) },
  ])
  await assert.rejects(
    resetFailedNpmScanRun(journal, mismatchCapture.capture, '/tmp'),
    /Prior staged-byte scan run identity differs from its journal\./u,
  )
})

test('resetFailedNpmScanRun leaves journal unchanged when run did not fail or has artifacts', async () => {
  const journal = makeJournal()

  const inProgressCapture = createMockCapture([
    {
      code: 0,
      stdout: JSON.stringify(
        makeRunPayload({ status: 'in_progress', conclusion: null }),
      ),
    },
  ])
  assert.equal(
    await resetFailedNpmScanRun(journal, inProgressCapture.capture, '/tmp'),
    journal,
  )

  const succeededCapture = createMockCapture([
    {
      code: 0,
      stdout: JSON.stringify(makeRunPayload({ conclusion: 'success' })),
    },
  ])
  assert.equal(
    await resetFailedNpmScanRun(journal, succeededCapture.capture, '/tmp'),
    journal,
  )

  const withArtifactsCapture = createMockCapture([
    {
      code: 0,
      stdout: JSON.stringify(makeRunPayload({ conclusion: 'failure' })),
    },
    {
      code: 0,
      stdout: JSON.stringify({ total_count: 1, artifacts: [{ id: 5 }] }),
    },
  ])
  assert.equal(
    await resetFailedNpmScanRun(journal, withArtifactsCapture.capture, '/tmp'),
    journal,
  )
})

test('resetFailedNpmScanRun throws when recovery is pending or rerun limit is exhausted', async () => {
  const withIntent = makeJournal({
    scanRerunCount: 1,
    scanRerunIntent: {
      runId: 901,
      fromAttempt: 1,
      requestedAt: 1000,
      headSha: SOURCE_SHA,
    },
  })
  const intentCapture = createMockCapture([
    {
      code: 0,
      stdout: JSON.stringify(makeRunPayload({ conclusion: 'timed_out' })),
    },
  ])
  await assert.rejects(
    resetFailedNpmScanRun(withIntent, intentCapture.capture, '/tmp'),
    /Scan recovery is pending or exhausted; inspect the existing run before retrying\./u,
  )

  const exhausted = makeJournal({ scanRerunCount: NPM_SCAN_MAX_RERUNS })
  const exhaustedCapture = createMockCapture([
    {
      code: 0,
      stdout: JSON.stringify(makeRunPayload({ conclusion: 'startup_failure' })),
    },
  ])
  await assert.rejects(
    resetFailedNpmScanRun(exhausted, exhaustedCapture.capture, '/tmp'),
    /Scan recovery is pending or exhausted; inspect the existing run before retrying\./u,
  )
})

test('resetFailedNpmScanRun resets scan fields, deduplicates scanBaselineRunIds, and writes journal', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-scan-recovery-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const initial = makeJournal()
  const mock1 = createMockCapture([
    {
      code: 0,
      stdout: JSON.stringify(makeRunPayload({ conclusion: 'startup_failure' })),
    },
    {
      code: 0,
      stdout: JSON.stringify({ total_count: 0, artifacts: [] }),
    },
  ])

  const next1 = await resetFailedNpmScanRun(initial, mock1.capture, dir)
  assert.deepEqual(next1.scanBaselineRunIds, [901])
  assert.equal(next1.scanRerunCount, 1)
  assert.notEqual(next1.scanCoordinatorId, SCAN_COORDINATOR_ID)
  assert.equal(next1.scanPolicyAlertCount, undefined)
  assert.equal(next1.scanPublishRunId, undefined)
  assert.equal(next1.scanRunAttempt, undefined)
  assert.equal(next1.scanRunId, undefined)
  assert.equal(next1.scanSpecHash, undefined)
  assert.deepEqual(readNpmPublishJournal(dir), parseNpmPublishJournal(next1))

  // Second reset with existing scanBaselineRunIds preserves existing entries and deduplicates.
  const second = makeJournal({
    scanBaselineRunIds: [800, 901],
    scanRerunCount: 1,
  })
  const mock2 = createMockCapture([
    {
      code: 0,
      stdout: JSON.stringify(makeRunPayload({ conclusion: 'timed_out' })),
    },
    {
      code: 0,
      stdout: JSON.stringify({ total_count: 0, artifacts: [] }),
    },
  ])
  const next2 = await resetFailedNpmScanRun(second, mock2.capture, dir)
  assert.deepEqual(next2.scanBaselineRunIds, [800, 901])
  assert.equal(next2.scanRerunCount, 2)
})
