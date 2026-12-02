import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { NpmPublishJournal } from '../../../../../../.vowen/scripts/npm/publish/journal.mts'
import {
  NPM_CONTINUATION_MAX_STARTS,
  assertNpmContinuationJournal,
  npmContinuationId,
  npmContinuationLogDir,
  npmContinuationPath,
  parseNpmContinuationState,
  readNpmContinuationState,
  writeNpmContinuationState,
} from '../../../../../../.vowen/scripts/npm/publish/continuation/state.mts'
import type {
  NpmContinuationIdentity,
  NpmContinuationState,
} from '../../../../../../.vowen/scripts/npm/publish/continuation/state.mts'

const SHA = 'a'.repeat(40)
const STAGE_ID = '11111111-1111-4111-8111-111111111111'
const COORDINATOR_ID = '22222222-2222-4222-8222-222222222222'

function createIdentity(
  overrides: Partial<NpmContinuationIdentity> = {},
): NpmContinuationIdentity {
  return {
    repository: 'vowen-org/vowen',
    sourceSha: SHA,
    packageName: 'vowen',
    version: '1.2.3',
    stageId: STAGE_ID,
    runId: 42,
    runAttempt: 1,
    coordinatorId: COORDINATOR_ID,
    ...overrides,
  }
}

function createState(
  overrides: Partial<NpmContinuationState> = {},
): NpmContinuationState {
  const identity = createIdentity(overrides)
  return {
    ...identity,
    schemaVersion: 1,
    id: npmContinuationId(identity),
    state: 'pending',
    starts: 0,
    ...overrides,
  }
}

function createJournal(
  overrides: Partial<NpmPublishJournal> = {},
): NpmPublishJournal {
  return {
    schemaVersion: 1,
    repository: 'vowen-org/vowen',
    taskName: 'publish:npm',
    coordinatorId: COORDINATOR_ID,
    specHash: 'b'.repeat(64),
    ref: 'main',
    baselineRunIds: [],
    dispatchRunId: 42,
    publishSourceRunAttempt: 1,
    distTag: 'latest',
    packageName: 'vowen',
    targetVersion: '1.2.3',
    stageId: STAGE_ID,
    sourceSha: SHA,
    ...overrides,
  }
}

test('npmContinuationId normalizes repository case and is deterministic', () => {
  const lower = npmContinuationId(
    createIdentity({ repository: 'vowen-org/vowen' }),
  )
  const mixed = npmContinuationId(
    createIdentity({ repository: 'Vowen-Org/Vowen' }),
  )
  assert.match(lower, /^[a-f\d]{64}$/u)
  assert.equal(lower, mixed)
})

test('npmContinuationPath and npmContinuationLogDir validate IDs and resolve cache paths', () => {
  const id = npmContinuationId(createIdentity())
  const cwd = path.join(os.tmpdir(), 'vowen-state-paths')

  assert.equal(
    npmContinuationPath(cwd, id),
    path.join(
      cwd,
      '.cache',
      'vowen',
      'npm-publish',
      'continuations',
      `${id}.json`,
    ),
  )
  assert.equal(
    npmContinuationLogDir(cwd, id),
    path.join(cwd, '.cache', 'vowen', 'npm-publish', 'continuations', id),
  )

  for (const badId of ['', 'abc', 'g'.repeat(64), `${id}0`]) {
    assert.throws(
      () => npmContinuationPath(cwd, badId),
      /Invalid npm continuation ID\./,
    )
    assert.throws(
      () => npmContinuationLogDir(cwd, badId),
      /Invalid npm continuation ID\./,
    )
  }
})

test('parseNpmContinuationState accepts all valid states and optional fields', () => {
  for (const stateName of [
    'pending',
    'running',
    'authentication-required',
    'blocked',
    'published',
  ] as const) {
    const state = createState({
      state: stateName,
      starts: NPM_CONTINUATION_MAX_STARTS,
      code: 'NPM_AUTH_REQUIRED',
      notified: true,
    })
    assert.deepEqual(parseNpmContinuationState(state), state)
  }
})

test('parseNpmContinuationState rejects malformed values and mismatched IDs', () => {
  for (const nonObject of [null, undefined, 'str', 123, []]) {
    assert.throws(
      () => parseNpmContinuationState(nonObject),
      /Invalid npm continuation state\./,
    )
  }

  const base = createState()
  const invalidCases: Array<Record<string, unknown>> = [
    { ...base, schemaVersion: 2 },
    { ...base, repository: 123 },
    { ...base, repository: 'invalid' },
    { ...base, sourceSha: 'short' },
    { ...base, packageName: 'INVALID_PKG' },
    { ...base, version: 'not-semver' },
    { ...base, stageId: 'bad-uuid' },
    { ...base, coordinatorId: 'bad-uuid' },
    { ...base, runId: 0 },
    { ...base, runId: 1.5 },
    { ...base, runAttempt: 0 },
    { ...base, starts: -1 },
    { ...base, starts: NPM_CONTINUATION_MAX_STARTS + 1 },
    { ...base, state: 'unknown' },
    { ...base, code: 123 },
    { ...base, code: 'bad_code' },
    { ...base, notified: 'yes' },
  ]

  for (const invalid of invalidCases) {
    assert.throws(
      () => parseNpmContinuationState(invalid),
      /Invalid npm continuation state\./,
    )
  }

  assert.throws(
    () =>
      parseNpmContinuationState({
        ...base,
        id: 'f'.repeat(64),
      }),
    /Npm continuation identity changed\./,
  )
})

test('writeNpmContinuationState and readNpmContinuationState round-trip and handle missing/corrupt files', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-cont-state-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const state = createState({ code: 'NPM_RETRY', notified: false })
  assert.equal(readNpmContinuationState(dir, state.id), undefined)

  writeNpmContinuationState(dir, state)
  const filePath = npmContinuationPath(dir, state.id)
  assert.equal(statSync(filePath).mode & 0o777, 0o600)
  assert.deepEqual(readNpmContinuationState(dir, state.id), state)

  // Invalid JSON rethrows (not ENOENT).
  writeFileSync(filePath, '{bad json', 'utf8')
  assert.throws(() => readNpmContinuationState(dir, state.id), SyntaxError)

  // Directory at target path triggers EISDIR (rethrows non-ENOENT error).
  const otherIdentity = createIdentity({ version: '2.0.0' })
  const otherId = npmContinuationId(otherIdentity)
  mkdirSync(npmContinuationPath(dir, otherId), { recursive: true })
  assert.throws(
    () => readNpmContinuationState(dir, otherId),
    (error: NodeJS.ErrnoException) => error.code === 'EISDIR',
  )
})

test('assertNpmContinuationJournal validates matching and mismatching journal fields', () => {
  const state = createState({ repository: 'Vowen-Org/Vowen' })
  const matchingJournal = createJournal({ repository: 'vowen-org/vowen' })
  assert.doesNotThrow(() =>
    assertNpmContinuationJournal(state, matchingJournal),
  )

  assert.throws(
    () => assertNpmContinuationJournal(state, undefined),
    /Npm continuation differs from its journal\./,
  )

  const mismatches: Array<Partial<NpmPublishJournal>> = [
    { repository: 'other-org/vowen' },
    { coordinatorId: '33333333-3333-4333-8333-333333333333' },
    { dispatchRunId: 99 },
    { publishSourceRunAttempt: 2 },
    { sourceSha: 'c'.repeat(40) },
    { packageName: 'other-pkg' },
    { targetVersion: '9.9.9' },
    { stageId: '33333333-3333-4333-8333-333333333333' },
  ]
  for (const mismatch of mismatches) {
    assert.throws(
      () =>
        assertNpmContinuationJournal(
          state,
          createJournal({ ...matchingJournal, ...mismatch }),
        ),
      /Npm continuation differs from its journal\./,
    )
  }
})
