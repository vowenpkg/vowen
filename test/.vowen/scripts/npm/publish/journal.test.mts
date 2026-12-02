import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  archiveCompletedNpmPublishJournal,
  npmJournalRerunFields,
  npmPublishJournalPath,
  npmPublishLockPath,
  parseNpmPublishJournal,
  readNpmPublishJournal,
  withNpmPublishLock,
  writeNpmPublishJournal,
} from '../../../../../.vowen/scripts/npm/publish/journal.mts'
import type { NpmPublishJournal } from '../../../../../.vowen/scripts/npm/publish/journal.mts'

const VALID_COORDINATOR_ID = '11111111-1111-4111-8111-111111111111'
const VALID_SCAN_COORDINATOR_ID = '22222222-2222-4222-8222-222222222222'
const VALID_STAGE_ID = '33333333-3333-4333-8333-333333333333'
const VALID_SPEC_HASH = 'a'.repeat(64)
const VALID_SCAN_SPEC_HASH = 'b'.repeat(64)
const VALID_SHA1 = 'c'.repeat(40)
const VALID_SOURCE_SHA = 'd'.repeat(40)
const VALID_HEAD_SHA = 'e'.repeat(40)
const VALID_SHA512 = `${'A'.repeat(86)}==`

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-npm-journal-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeBaseJournal(
  overrides: Partial<NpmPublishJournal> = {},
): NpmPublishJournal {
  return {
    schemaVersion: 1,
    repository: 'owner/repo',
    taskName: 'publish-npm',
    coordinatorId: VALID_COORDINATOR_ID,
    specHash: VALID_SPEC_HASH,
    ref: 'refs/heads/main',
    baselineRunIds: [101, 102],
    distTag: 'latest',
    ...overrides,
  }
}

test('parseNpmPublishJournal rejects non-plain objects', () => {
  class CustomJournal {}
  assert.equal(parseNpmPublishJournal(null), undefined)
  assert.equal(parseNpmPublishJournal('journal'), undefined)
  assert.equal(parseNpmPublishJournal(123), undefined)
  assert.equal(parseNpmPublishJournal([]), undefined)
  assert.equal(parseNpmPublishJournal(new CustomJournal()), undefined)
})

test('parseNpmPublishJournal validates identity, run lists, and optional fields', () => {
  const base = makeBaseJournal()
  const invalidCases: Array<Record<string, unknown>> = [
    { ...base, schemaVersion: 2 },
    { ...base, repository: 'invalid-repo' },
    { ...base, repository: 42 },
    { ...base, taskName: '' },
    { ...base, coordinatorId: 'not-a-uuid' },
    { ...base, specHash: 'short' },
    { ...base, ref: '' },
    { ...base, distTag: '' },
    { ...base, baselineRunIds: 'bad' },
    { ...base, baselineRunIds: [0] },
    { ...base, baselineRunIds: [1.5] },
    { ...base, scanBaselineRunIds: 'bad' },
    { ...base, scanBaselineRunIds: [-1] },
    { ...base, targetVersion: 123 },
    { ...base, dispatchRunId: 0 },
    { ...base, scanCoordinatorId: 'bad-uuid' },
    { ...base, scanSpecHash: 'bad-hash' },
    { ...base, retries: { invalid: {} } },
    { ...base, scanRerunCount: 99 },
  ]
  for (const candidate of invalidCases) {
    assert.equal(parseNpmPublishJournal(candidate), undefined)
  }
})

test('parseNpmPublishJournal validates evidence, flags, digests, stages, and approvals', () => {
  const approvedBase = makeBaseJournal({
    approved: true,
    stageId: VALID_STAGE_ID,
    stageSha1: VALID_SHA1,
    stageSha512: VALID_SHA512,
    sourceSha: VALID_SOURCE_SHA,
  })
  const invalidCases: Array<Record<string, unknown>> = [
    { ...approvedBase, approved: 'yes' },
    { ...approvedBase, published: 'no' },
    { ...approvedBase, pendingPullRequest: 'https://example.com/pull/1' },
    { ...approvedBase, pendingPullRequest: 123 },
    { ...approvedBase, resumePublish: 'true' },
    { ...approvedBase, stageSha1: 'bad-sha1' },
    { ...approvedBase, stageSha512: 'not base64!' },
    { ...approvedBase, sourceSha: 'bad-source-sha' },
    { ...approvedBase, stageId: 'bad-stage-id' },
    { ...approvedBase, targetVersion: 'not-semver' },
    { ...makeBaseJournal(), approved: true },
    { ...makeBaseJournal(), approved: false, published: true },
    { ...approvedBase, completedStages: 'not-an-array' },
    { ...approvedBase, completedStages: [null] },
    {
      ...approvedBase,
      completedStages: [
        {
          name: 'pkg',
          version: 'bad',
          stageId: VALID_STAGE_ID,
          stageSha1: VALID_SHA1,
          stageSha512: VALID_SHA512,
          sourceSha: VALID_SOURCE_SHA,
        },
      ],
    },
  ]
  for (const candidate of invalidCases) {
    assert.equal(parseNpmPublishJournal(candidate), undefined)
  }
})

test('parseNpmPublishJournal normalizes optional, rerun, and completedStages fields', () => {
  const input = makeBaseJournal({
    dispatchRunId: 500,
    publishSourceRunAttempt: 2,
    targetVersion: '1.2.3-beta.1',
    packageName: '@vowen/pkg',
    stageId: VALID_STAGE_ID,
    stageSha1: VALID_SHA1,
    stageSha512: VALID_SHA512,
    sourceSha: VALID_SOURCE_SHA,
    scanRunId: 600,
    scanRunAttempt: 1,
    scanCoordinatorId: VALID_SCAN_COORDINATOR_ID,
    scanSpecHash: VALID_SCAN_SPEC_HASH,
    scanRerunCount: 1,
    scanRerunIntent: {
      runId: 600,
      fromAttempt: 1,
      requestedAt: 1_700_000_000_000,
      headSha: VALID_HEAD_SHA,
    },
    scanBaselineRunIds: [10, 20],
    scanPublishRunId: 700,
    scanPolicyAlertCount: 0,
    approved: true,
    published: true,
    pendingPullRequest: 'https://github.com/owner/repo/pull/42',
    coverageToolingRef: 'refs/heads/coverage',
    resumePublish: true,
    retries: {
      finalize: {
        attempts: 1,
        nextRetryAt: 1000,
        lastCode: 'ETIMEDOUT',
        state: 'pending',
      },
    },
    completedStages: [
      {
        name: '@vowen/pkg',
        version: '1.2.3-beta.1',
        stageId: VALID_STAGE_ID,
        stageSha1: VALID_SHA1,
        stageSha512: VALID_SHA512,
        sourceSha: VALID_SOURCE_SHA,
      },
    ],
  })

  const parsed = parseNpmPublishJournal(input)
  assert.ok(parsed)
  assert.equal(parsed.approved, true)
  assert.equal(parsed.published, true)
  assert.equal(parsed.dispatchRunId, 500)
  assert.equal(parsed.publishSourceRunAttempt, 2)
  assert.deepEqual(parsed.scanBaselineRunIds, [10, 20])
  assert.equal(parsed.scanCoordinatorId, VALID_SCAN_COORDINATOR_ID)
  assert.equal(parsed.scanPolicyAlertCount, 0)
  assert.equal(parsed.scanPublishRunId, 700)
  assert.equal(parsed.scanRunAttempt, 1)
  assert.equal(parsed.scanRunId, 600)
  assert.equal(parsed.scanSpecHash, VALID_SCAN_SPEC_HASH)
  assert.equal(parsed.coverageToolingRef, 'refs/heads/coverage')
  assert.equal(
    parsed.pendingPullRequest,
    'https://github.com/owner/repo/pull/42',
  )
  assert.equal(parsed.resumePublish, true)
  assert.equal(parsed.retries?.finalize?.lastCode, 'ETIMEDOUT')
  assert.equal(parsed.scanRerunCount, 1)
  assert.equal(parsed.scanRerunIntent?.headSha, VALID_HEAD_SHA)
  assert.equal(parsed.completedStages?.length, 1)

  const minimal = parseNpmPublishJournal(makeBaseJournal())
  assert.ok(minimal)
  assert.equal(minimal.approved, false)
  assert.equal(minimal.published, false)
  assert.equal(minimal.scanPolicyAlertCount, undefined)
  assert.equal(minimal.retries, undefined)
  assert.equal(minimal.completedStages, undefined)
  assert.deepEqual(npmJournalRerunFields({}), {})
})

test('readNpmPublishJournal and writeNpmPublishJournal handle persistence and errors', t => {
  const dir = makeTempDir(t)
  assert.equal(readNpmPublishJournal(dir), undefined)

  const journal = makeBaseJournal()
  assert.throws(
    () =>
      writeNpmPublishJournal(dir, {
        ...journal,
        schemaVersion: 2 as unknown as 1,
      }),
    /Refusing to persist a malformed npm publish journal\./,
  )

  writeNpmPublishJournal(dir, journal)
  const filePath = npmPublishJournalPath(dir)
  assert.equal(existsSync(filePath), true)
  assert.equal(statSync(filePath).mode & 0o777, 0o600)

  const loaded = readNpmPublishJournal(dir)
  assert.equal(loaded?.coordinatorId, VALID_COORDINATOR_ID)

  writeFileSync(filePath, JSON.stringify({ invalid: true }))
  assert.throws(
    () => readNpmPublishJournal(dir),
    /Npm publish journal is malformed; refusing to dispatch again\./,
  )

  writeFileSync(filePath, '{not-json')
  assert.throws(() => readNpmPublishJournal(dir), SyntaxError)
})

test('archiveCompletedNpmPublishJournal validates state and archives completed journal', t => {
  const dir = makeTempDir(t)
  const unfinished = makeBaseJournal({ published: false })
  assert.throws(
    () => archiveCompletedNpmPublishJournal(dir, unfinished),
    /Refusing to archive an unfinished npm publish journal\./,
  )

  const finished = makeBaseJournal({
    approved: true,
    published: true,
    stageId: VALID_STAGE_ID,
    stageSha1: VALID_SHA1,
    stageSha512: VALID_SHA512,
    sourceSha: VALID_SOURCE_SHA,
  })
  assert.throws(
    () => archiveCompletedNpmPublishJournal(dir, finished),
    /Completed npm publish journal disappeared before archive\./,
  )

  writeNpmPublishJournal(dir, finished)
  const archivedPath = archiveCompletedNpmPublishJournal(dir, finished)
  assert.equal(
    archivedPath,
    path.join(
      path.dirname(npmPublishJournalPath(dir)),
      'completed',
      `${VALID_COORDINATOR_ID}.json`,
    ),
  )
  assert.equal(existsSync(archivedPath), true)
  assert.equal(existsSync(npmPublishJournalPath(dir)), false)

  writeNpmPublishJournal(dir, finished)
  assert.throws(
    () => archiveCompletedNpmPublishJournal(dir, finished),
    /Completed npm publish journal archive already exists/,
  )
})

test('withNpmPublishLock acquires, cleans up on error, and handles lock conflicts', async t => {
  const dir = makeTempDir(t)
  const lockFile = npmPublishLockPath(dir)

  const value = await withNpmPublishLock(dir, async () => {
    assert.equal(existsSync(lockFile), true)
    assert.equal(readFileSync(lockFile, 'utf8').trim(), String(process.pid))
    return 'done'
  })
  assert.equal(value, 'done')
  assert.equal(existsSync(lockFile), false)

  await assert.rejects(
    withNpmPublishLock(dir, async () => {
      throw new Error('operation failed')
    }),
    /operation failed/,
  )
  assert.equal(existsSync(lockFile), false)

  mkdirSync(path.dirname(lockFile), { recursive: true })

  // Malformed lock owner
  writeFileSync(lockFile, 'not-a-pid\n')
  await assert.rejects(
    withNpmPublishLock(dir, async () => 'unreachable'),
    (error: NodeJS.ErrnoException) =>
      error.code === 'NPM_PUBLISH_LOCK_MALFORMED',
  )

  // Live lock owner (current process PID)
  writeFileSync(lockFile, `${process.pid}\n`)
  await assert.rejects(
    withNpmPublishLock(dir, async () => 'unreachable'),
    (error: NodeJS.ErrnoException) => error.code === 'NPM_PUBLISH_LOCK_BUSY',
  )

  // Non-ESRCH error from process.kill (e.g. EPERM)
  writeFileSync(lockFile, '999999\n')
  t.mock.method(process, 'kill', () => {
    throw Object.assign(new Error('Operation not permitted'), { code: 'EPERM' })
  })
  await assert.rejects(
    withNpmPublishLock(dir, async () => 'unreachable'),
    (error: NodeJS.ErrnoException) => error.code === 'EPERM',
  )
  t.mock.restoreAll()

  // Stale lock owner (ESRCH) is removed and replaced
  t.mock.method(process, 'kill', () => {
    throw Object.assign(new Error('No such process'), { code: 'ESRCH' })
  })
  const recovered = await withNpmPublishLock(dir, async () => 'recovered')
  assert.equal(recovered, 'recovered')
  assert.equal(existsSync(lockFile), false)
  t.mock.restoreAll()

  // Non-EEXIST error when opening lock file
  const lockDir = path.dirname(lockFile)
  chmodSync(lockDir, 0o555)
  try {
    await assert.rejects(
      withNpmPublishLock(dir, async () => 'unreachable'),
      (error: NodeJS.ErrnoException) => error.code === 'EACCES',
    )
  } finally {
    chmodSync(lockDir, 0o755)
  }
})
