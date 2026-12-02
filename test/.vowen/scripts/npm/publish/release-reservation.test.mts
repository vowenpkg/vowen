import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  completeNpmReleaseReservation,
  isNpmReleaseMergeTitle,
  mergeNpmReleaseReservation,
  readAppliedVowenPackRef,
} from '../../../../../.vowen/scripts/npm/publish/release-reservation.mts'
import type { runCapture } from '../../../../../.vowen/scripts/registry/shared.mts'

const REPO = 'owner/repo'
const PR_URL = `https://github.com/${REPO}/pull/42`
const VERSION = '1.2.3-beta.1'
const TITLE = `chore: bump version to ${VERSION}`
const HEAD_REF = `npm-publish-v${VERSION}`
const HEAD_SHA = 'a'.repeat(40)
const MERGE_SHA = 'b'.repeat(40)
const PACK_REF = 'c'.repeat(40)
const DIGEST_A = `sha256:${'1'.repeat(64)}`
const DIGEST_B = `sha256:${'2'.repeat(64)}`
const DIGEST_C = `sha256:${'3'.repeat(64)}`

function makePackReceipt(overrides: Record<string, unknown> = {}) {
  const ociOverrides =
    typeof overrides['oci'] === 'object' && overrides['oci'] !== null
      ? (overrides['oci'] as Record<string, unknown>)
      : {}
  return {
    checkedAt: 1_700_000_000_000,
    ref: PACK_REF,
    ...overrides,
    oci:
      'oci' in overrides && overrides['oci'] === null
        ? null
        : {
            revision: PACK_REF,
            manifestDigest: DIGEST_A,
            configDigest: DIGEST_B,
            created: '2026-01-01T00:00:00Z',
            layerDigests: [DIGEST_C],
            ...ociOverrides,
          },
  }
}

function writePackFiles(
  cwd: string,
  receipt: unknown,
  appliedRef: string = PACK_REF,
) {
  const dir = path.join(cwd, '.cache', 'vowen', 'vowen')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'ensure-current.json'), JSON.stringify(receipt))
  writeFileSync(path.join(dir, 'bundle-applied'), `${appliedRef}\n`)
}

function makePullMetadata(overrides: Record<string, unknown> = {}) {
  return {
    number: 42,
    state: 'open',
    draft: false,
    merged: false,
    title: TITLE,
    base: {
      ref: 'main',
      repo: { full_name: REPO },
    },
    head: {
      ref: HEAD_REF,
      sha: HEAD_SHA,
      repo: { full_name: REPO },
    },
    ...overrides,
  }
}

type CaptureStep = {
  match?: (cmd: string, args: string[], cwd: string) => void
  code?: number
  stdout?: string
  stderr?: string
}

function createCaptureStub(steps: CaptureStep[]): {
  capture: typeof runCapture
  calls: Array<{ cmd: string; args: string[]; cwd: string }>
} {
  const calls: Array<{ cmd: string; args: string[]; cwd: string }> = []
  let index = 0
  const capture: typeof runCapture = async (cmd, args, cwd) => {
    calls.push({ cmd, args, cwd })
    const step = steps[index]
    index += 1
    assert.ok(
      step,
      `Unexpected capture call #${index}: ${cmd} ${args.join(' ')}`,
    )
    step.match?.(cmd, args, cwd)
    return {
      code: step.code ?? 0,
      stdout: step.stdout ?? '',
      stderr: step.stderr ?? '',
    }
  }
  return { capture, calls }
}

test('readAppliedVowenPackRef reads valid receipt and rejects missing or invalid receipts', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-release-pack-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.throws(
    () => readAppliedVowenPackRef(dir),
    /Applied vowen-pack receipt is missing/u,
  )

  writePackFiles(dir, makePackReceipt(), PACK_REF)
  assert.equal(readAppliedVowenPackRef(dir), PACK_REF)

  writeFileSync(
    path.join(dir, '.cache', 'vowen', 'vowen', 'ensure-current.json'),
    '{not json',
  )
  assert.throws(
    () => readAppliedVowenPackRef(dir),
    /Applied vowen-pack receipt is missing/u,
  )

  const invalidReceipts: Array<{ receipt: unknown; applied?: string }> = [
    { receipt: ['not-object'] },
    { receipt: { checkedAt: 'nope', ref: PACK_REF } },
    { receipt: { checkedAt: 1, ref: 123 } },
    { receipt: makePackReceipt({ oci: null }) },
    { receipt: makePackReceipt({ oci: { revision: 'short' } }) },
    { receipt: makePackReceipt({ ref: 'd'.repeat(40) }) },
    { receipt: makePackReceipt({ oci: { manifestDigest: 'bad' } }) },
    { receipt: makePackReceipt({ oci: { configDigest: 'bad' } }) },
    { receipt: makePackReceipt({ oci: { created: 'not-a-date' } }) },
    { receipt: makePackReceipt({ oci: { created: 123 } }) },
    { receipt: makePackReceipt({ oci: { layerDigests: [] } }) },
    { receipt: makePackReceipt({ oci: { layerDigests: 'bad' } }) },
    { receipt: makePackReceipt({ oci: { layerDigests: ['bad'] } }) },
    { receipt: makePackReceipt(), applied: 'e'.repeat(40) },
  ]

  for (const { receipt, applied } of invalidReceipts) {
    writePackFiles(dir, receipt, applied ?? PACK_REF)
    assert.throws(
      () => readAppliedVowenPackRef(dir),
      /Applied vowen-pack receipt is invalid or does not match/u,
    )
  }
})

test('isNpmReleaseMergeTitle matches plain and PR-suffixed squash titles', () => {
  assert.equal(isNpmReleaseMergeTitle(TITLE, TITLE, 42), true)
  assert.equal(isNpmReleaseMergeTitle(TITLE, `${TITLE} (#42)`, 42), true)
  assert.equal(isNpmReleaseMergeTitle(TITLE, `${TITLE} (#43)`, 42), false)
  assert.equal(isNpmReleaseMergeTitle(TITLE, 'other', 42), false)
})

test('mergeNpmReleaseReservation validates PR URL identity', async () => {
  const { capture } = createCaptureStub([])
  for (const badUrl of [
    `http://github.com/${REPO}/pull/42`,
    `https://example.com/${REPO}/pull/42`,
    `https://github.com/${REPO}/pull/42/files`,
    `https://github.com/${REPO}/issues/42`,
    `https://github.com/${REPO}/pull/0`,
    `https://github.com/other/repo/pull/42`,
  ]) {
    await assert.rejects(
      () =>
        mergeNpmReleaseReservation({
          cwd: '/tmp',
          repository: REPO,
          pullRequestUrl: badUrl,
          capture,
        }),
      /Release PR URL does not match the local repository/u,
    )
  }
})

test('mergeNpmReleaseReservation merges open PR and verifies squash commit', async () => {
  const { capture, calls } = createCaptureStub([
    {
      stdout: 'main\ttrue\n',
      match: (cmd, args) => {
        assert.equal(cmd, 'gh')
        assert.equal(args[1], `repos/${REPO}`)
      },
    },
    { stdout: JSON.stringify(makePullMetadata()) },
    { stdout: '1\n' },
    { stdout: `${HEAD_SHA}\ttrue\n` },
    {
      stdout: '',
      match: (_cmd, args) => {
        assert.equal(args[0], 'pr')
        assert.equal(args[1], 'merge')
        assert.ok(args.includes('--admin'))
      },
    },
    { stdout: `true\t${MERGE_SHA}\n` },
    { stdout: `${MERGE_SHA}\ttrue\t${TITLE} (#42)\n` },
  ])

  const result = await mergeNpmReleaseReservation({
    cwd: '/repo',
    repository: REPO,
    pullRequestUrl: `https://github.com/OWNER/REPO/pull/42`,
    capture,
  })

  assert.deepEqual(result, {
    headSha: HEAD_SHA,
    merged: false,
    title: TITLE,
    version: VERSION,
    mergeCommitSha: MERGE_SHA,
  })
  assert.equal(calls.length, 7)
})

test('mergeNpmReleaseReservation skips merge when PR is already closed and merged', async () => {
  const { capture, calls } = createCaptureStub([
    { stdout: 'main\tfalse\n' },
    {
      stdout: JSON.stringify(
        makePullMetadata({ state: 'closed', merged: true }),
      ),
    },
    { stdout: '1\n' },
    { stdout: `${HEAD_SHA}\ttrue\n` },
    { stdout: `true\t${MERGE_SHA}\n` },
    { stdout: `${MERGE_SHA}\ttrue\t${TITLE}\n` },
  ])

  const result = await mergeNpmReleaseReservation({
    cwd: '/repo',
    repository: REPO,
    pullRequestUrl: PR_URL,
    capture,
  })

  assert.equal(result.mergeCommitSha, MERGE_SHA)
  assert.equal(calls.length, 6)
})

test('mergeNpmReleaseReservation rejects gh command failures and malformed responses', async () => {
  await assert.rejects(
    () =>
      mergeNpmReleaseReservation({
        cwd: '/repo',
        repository: REPO,
        pullRequestUrl: PR_URL,
        capture: createCaptureStub([{ code: 1 }]).capture,
      }),
    /Could not verify local GitHub admin access/u,
  )

  await assert.rejects(
    () =>
      mergeNpmReleaseReservation({
        cwd: '/repo',
        repository: REPO,
        pullRequestUrl: PR_URL,
        capture: createCaptureStub([{ stdout: '\n' }]).capture,
      }),
    /GitHub did not return the repository default branch/u,
  )

  await assert.rejects(
    () =>
      mergeNpmReleaseReservation({
        cwd: '/repo',
        repository: REPO,
        pullRequestUrl: PR_URL,
        capture: createCaptureStub([{ stdout: 'main\ttrue' }, { code: 1 }])
          .capture,
      }),
    /Could not read the release PR metadata/u,
  )

  for (const badPullStdout of ['{bad json', '[]']) {
    await assert.rejects(
      () =>
        mergeNpmReleaseReservation({
          cwd: '/repo',
          repository: REPO,
          pullRequestUrl: PR_URL,
          capture: createCaptureStub([
            { stdout: 'main\ttrue' },
            { stdout: badPullStdout },
          ]).capture,
        }),
      /GitHub returned malformed release PR metadata/u,
    )
  }
})

test('mergeNpmReleaseReservation rejects mismatched PR metadata', async () => {
  const invalidPulls = [
    makePullMetadata({ title: 123 }),
    makePullMetadata({ title: 'chore: unrelated PR' }),
    makePullMetadata({
      head: { ref: HEAD_REF, sha: 'bad', repo: { full_name: REPO } },
    }),
    makePullMetadata({ number: 99 }),
    makePullMetadata({ state: 'closed', merged: false }),
    makePullMetadata({ draft: true }),
    makePullMetadata({
      head: { ref: HEAD_REF, sha: HEAD_SHA, repo: { full_name: 'other/repo' } },
    }),
    makePullMetadata({
      base: { ref: 'main', repo: { full_name: 'other/repo' } },
    }),
    makePullMetadata({
      base: { ref: 'develop', repo: { full_name: REPO } },
    }),
    makePullMetadata({
      head: { ref: 'other-branch', sha: HEAD_SHA, repo: { full_name: REPO } },
    }),
  ]

  for (const pull of invalidPulls) {
    await assert.rejects(
      () =>
        mergeNpmReleaseReservation({
          cwd: '/repo',
          repository: REPO,
          pullRequestUrl: PR_URL,
          capture: createCaptureStub([
            { stdout: 'main\ttrue' },
            { stdout: JSON.stringify(pull) },
          ]).capture,
        }),
      /Release PR metadata does not match the signed npm reservation/u,
    )
  }
})

test('mergeNpmReleaseReservation rejects invalid commits, permissions, and merge states', async () => {
  const validPull = JSON.stringify(makePullMetadata())

  await assert.rejects(
    () =>
      mergeNpmReleaseReservation({
        cwd: '/repo',
        repository: REPO,
        pullRequestUrl: PR_URL,
        capture: createCaptureStub([
          { stdout: 'main\ttrue' },
          { stdout: validPull },
          { code: 1 },
        ]).capture,
      }),
    /Could not verify the release PR commit count/u,
  )

  await assert.rejects(
    () =>
      mergeNpmReleaseReservation({
        cwd: '/repo',
        repository: REPO,
        pullRequestUrl: PR_URL,
        capture: createCaptureStub([
          { stdout: 'main\ttrue' },
          { stdout: validPull },
          { stdout: '2' },
        ]).capture,
      }),
    /Release PR must contain exactly one signed npm bump commit/u,
  )

  await assert.rejects(
    () =>
      mergeNpmReleaseReservation({
        cwd: '/repo',
        repository: REPO,
        pullRequestUrl: PR_URL,
        capture: createCaptureStub([
          { stdout: 'main\ttrue' },
          { stdout: validPull },
          { stdout: '1' },
          { code: 1 },
        ]).capture,
      }),
    /Could not verify the release PR head signature/u,
  )

  await assert.rejects(
    () =>
      mergeNpmReleaseReservation({
        cwd: '/repo',
        repository: REPO,
        pullRequestUrl: PR_URL,
        capture: createCaptureStub([
          { stdout: 'main\ttrue' },
          { stdout: validPull },
          { stdout: '1' },
          { stdout: `${HEAD_SHA}\tfalse` },
        ]).capture,
      }),
    /Release PR head is not a GitHub-verified signed commit/u,
  )

  await assert.rejects(
    () =>
      mergeNpmReleaseReservation({
        cwd: '/repo',
        repository: REPO,
        pullRequestUrl: PR_URL,
        capture: createCaptureStub([
          { stdout: 'main\tfalse' },
          { stdout: validPull },
          { stdout: '1' },
          { stdout: `${HEAD_SHA}\ttrue` },
        ]).capture,
      }),
    /Local GitHub identity lacks repository admin access/u,
  )

  await assert.rejects(
    () =>
      mergeNpmReleaseReservation({
        cwd: '/repo',
        repository: REPO,
        pullRequestUrl: PR_URL,
        capture: createCaptureStub([
          { stdout: 'main\ttrue' },
          { stdout: validPull },
          { stdout: '1' },
          { stdout: `${HEAD_SHA}\ttrue` },
          { code: 1 },
        ]).capture,
      }),
    /Could not squash-merge the verified release reservation PR/u,
  )

  await assert.rejects(
    () =>
      mergeNpmReleaseReservation({
        cwd: '/repo',
        repository: REPO,
        pullRequestUrl: PR_URL,
        capture: createCaptureStub([
          { stdout: 'main\ttrue' },
          { stdout: validPull },
          { stdout: '1' },
          { stdout: `${HEAD_SHA}\ttrue` },
          { stdout: '' },
          { code: 1 },
        ]).capture,
      }),
    /Could not verify the release reservation merge/u,
  )

  await assert.rejects(
    () =>
      mergeNpmReleaseReservation({
        cwd: '/repo',
        repository: REPO,
        pullRequestUrl: PR_URL,
        capture: createCaptureStub([
          { stdout: 'main\ttrue' },
          { stdout: validPull },
          { stdout: '1' },
          { stdout: `${HEAD_SHA}\ttrue` },
          { stdout: '' },
          { stdout: `false\t${MERGE_SHA}` },
        ]).capture,
      }),
    /GitHub did not report the release PR squash merge SHA/u,
  )

  await assert.rejects(
    () =>
      mergeNpmReleaseReservation({
        cwd: '/repo',
        repository: REPO,
        pullRequestUrl: PR_URL,
        capture: createCaptureStub([
          { stdout: 'main\ttrue' },
          { stdout: validPull },
          { stdout: '1' },
          { stdout: `${HEAD_SHA}\ttrue` },
          { stdout: '' },
          { stdout: `true\t${MERGE_SHA}` },
          { code: 1 },
        ]).capture,
      }),
    /Could not verify the squash-merge commit/u,
  )

  for (const badMergeVerification of [
    `${'f'.repeat(40)}\ttrue\t${TITLE}`,
    `${MERGE_SHA}\tfalse\t${TITLE}`,
    `${MERGE_SHA}\ttrue\twrong title`,
    `${MERGE_SHA}\ttrue`,
  ]) {
    await assert.rejects(
      () =>
        mergeNpmReleaseReservation({
          cwd: '/repo',
          repository: REPO,
          pullRequestUrl: PR_URL,
          capture: createCaptureStub([
            { stdout: 'main\ttrue' },
            { stdout: validPull },
            { stdout: '1' },
            { stdout: `${HEAD_SHA}\ttrue` },
            { stdout: '' },
            { stdout: `true\t${MERGE_SHA}` },
            { stdout: badMergeVerification },
          ]).capture,
        }),
      /GitHub did not verify the exact title-preserving squash commit/u,
    )
  }
})

test('completeNpmReleaseReservation reads pack ref, merges PR, and calls resume', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-release-complete-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writePackFiles(dir, makePackReceipt(), PACK_REF)

  const { capture } = createCaptureStub([
    { stdout: 'main\ttrue' },
    { stdout: JSON.stringify(makePullMetadata()) },
    { stdout: '1' },
    { stdout: `${HEAD_SHA}\ttrue` },
    { stdout: '' },
    { stdout: `true\t${MERGE_SHA}` },
    { stdout: `${MERGE_SHA}\ttrue\t${TITLE}` },
  ])

  let resumed:
    | {
        ref: string
        reservation: { headSha: string; title: string; version: string }
      }
    | undefined
  await completeNpmReleaseReservation({
    cwd: dir,
    repository: REPO,
    pullRequestUrl: PR_URL,
    capture,
    resume: async (coverageToolingRef, reservation) => {
      resumed = { ref: coverageToolingRef, reservation }
    },
  })

  assert.equal(resumed?.ref, PACK_REF)
  assert.equal(resumed?.reservation.headSha, HEAD_SHA)
  assert.equal(resumed?.reservation.title, TITLE)
  assert.equal(resumed?.reservation.version, VERSION)
})
