import assert from 'node:assert/strict'
import test from 'node:test'

import {
  NPM_PUBLISH_MAX_ATTEMPTS,
  NPM_SCAN_MAX_RERUNS,
  hasValidNpmPublishRetries,
  hasValidNpmScanRerun,
  isNpmPublishRetryOperation,
  isNpmPublishRetryState,
  isNpmRetryRunId,
  isNpmRetryTimestamp,
  npmPublishRetryDelay,
} from '../../../../../.vowen/scripts/npm/publish/retry-state.mts'

const VALID_SHA = 'a'.repeat(40)

function makeValidState(overrides: Record<string, unknown> = {}) {
  return {
    attempts: 1,
    nextRetryAt: 1000,
    lastCode: 'ETIMEDOUT',
    state: 'pending',
    ...overrides,
  }
}

test('isNpmPublishRetryOperation accepts only known operations', () => {
  assert.equal(isNpmPublishRetryOperation('finalize'), true)
  assert.equal(isNpmPublishRetryOperation('scan-rerun-inspect'), true)
  assert.equal(isNpmPublishRetryOperation('scan-rerun-observe'), true)
  for (const invalid of ['unknown', '', 123, null, undefined]) {
    assert.equal(isNpmPublishRetryOperation(invalid), false)
  }
})

test('isNpmPublishRetryState validates retry state shapes and invariants', () => {
  assert.equal(isNpmPublishRetryState(makeValidState()), true)
  assert.equal(
    isNpmPublishRetryState(makeValidState({ state: 'blocked' })),
    true,
  )
  assert.equal(
    isNpmPublishRetryState(
      makeValidState({
        attempts: NPM_PUBLISH_MAX_ATTEMPTS,
        nextRetryAt: 0,
        state: 'exhausted',
      }),
    ),
    true,
  )

  for (const nonObject of [null, undefined, [], 'pending', 42]) {
    assert.equal(isNpmPublishRetryState(nonObject), false)
  }

  for (const badAttempts of [0, -1, 1.5, NPM_PUBLISH_MAX_ATTEMPTS + 1, '1']) {
    assert.equal(
      isNpmPublishRetryState(makeValidState({ attempts: badAttempts })),
      false,
    )
  }

  for (const badNextRetryAt of [-1, 1.5, '0', Number.NaN]) {
    assert.equal(
      isNpmPublishRetryState(makeValidState({ nextRetryAt: badNextRetryAt })),
      false,
    )
  }

  for (const badCode of ['', 'lowercase', '1ABC', 'A'.repeat(65), 123]) {
    assert.equal(
      isNpmPublishRetryState(makeValidState({ lastCode: badCode })),
      false,
    )
  }

  assert.equal(
    isNpmPublishRetryState(makeValidState({ attempts: 2, state: 'exhausted' })),
    false,
  )
  assert.equal(
    isNpmPublishRetryState(makeValidState({ state: 'other' })),
    false,
  )
})

test('hasValidNpmPublishRetries accepts undefined or valid retry maps', () => {
  assert.equal(hasValidNpmPublishRetries(undefined), true)
  assert.equal(hasValidNpmPublishRetries({}), true)
  assert.equal(
    hasValidNpmPublishRetries({
      finalize: makeValidState(),
      'scan-rerun-inspect': makeValidState({ state: 'blocked' }),
      'scan-rerun-observe': makeValidState({
        attempts: NPM_PUBLISH_MAX_ATTEMPTS,
        nextRetryAt: 0,
        state: 'exhausted',
      }),
    }),
    true,
  )

  for (const nonPlain of [null, [], 'str', 123]) {
    assert.equal(hasValidNpmPublishRetries(nonPlain), false)
  }

  assert.equal(
    hasValidNpmPublishRetries({ invalidOp: makeValidState() }),
    false,
  )
  assert.equal(
    hasValidNpmPublishRetries({ finalize: makeValidState({ attempts: 0 }) }),
    false,
  )
})

test('hasValidNpmScanRerun validates scan rerun counts and intents', () => {
  assert.equal(hasValidNpmScanRerun({}), true)
  assert.equal(hasValidNpmScanRerun({ scanRerunCount: 0 }), true)
  assert.equal(
    hasValidNpmScanRerun({ scanRerunCount: NPM_SCAN_MAX_RERUNS }),
    true,
  )
  assert.equal(
    hasValidNpmScanRerun({
      scanRunId: 10,
      scanRerunCount: 1,
      scanRerunIntent: {
        runId: 10,
        fromAttempt: 1,
        requestedAt: 0,
        headSha: VALID_SHA,
      },
    }),
    true,
  )

  for (const badCount of [-1, 1.5, NPM_SCAN_MAX_RERUNS + 1, '1', null]) {
    assert.equal(hasValidNpmScanRerun({ scanRerunCount: badCount }), false)
  }

  const baseIntent = {
    runId: 10,
    fromAttempt: 1,
    requestedAt: 100,
    headSha: VALID_SHA,
  }

  assert.equal(
    hasValidNpmScanRerun({
      scanRunId: 10,
      scanRerunCount: 1,
      scanRerunIntent: null,
    }),
    false,
  )
  assert.equal(
    hasValidNpmScanRerun({
      scanRunId: 10,
      scanRerunCount: 1,
      scanRerunIntent: { ...baseIntent, runId: 0 },
    }),
    false,
  )
  assert.equal(
    hasValidNpmScanRerun({
      scanRunId: 11,
      scanRerunCount: 1,
      scanRerunIntent: baseIntent,
    }),
    false,
  )
  assert.equal(
    hasValidNpmScanRerun({
      scanRunId: 10,
      scanRerunCount: 1,
      scanRerunIntent: { ...baseIntent, fromAttempt: 0 },
    }),
    false,
  )
  assert.equal(
    hasValidNpmScanRerun({
      scanRunId: 10,
      scanRerunCount: 1,
      scanRerunIntent: { ...baseIntent, requestedAt: -1 },
    }),
    false,
  )
  assert.equal(
    hasValidNpmScanRerun({
      scanRunId: 10,
      scanRerunCount: 1,
      scanRerunIntent: { ...baseIntent, headSha: 'not-a-sha' },
    }),
    false,
  )
  assert.equal(
    hasValidNpmScanRerun({
      scanRunId: 10,
      scanRerunIntent: baseIntent,
    }),
    false,
  )
  assert.equal(
    hasValidNpmScanRerun({
      scanRunId: 10,
      scanRerunCount: 0,
      scanRerunIntent: baseIntent,
    }),
    false,
  )
})

test('isNpmRetryRunId and isNpmRetryTimestamp validate numeric ranges', () => {
  assert.equal(isNpmRetryRunId(1), true)
  assert.equal(isNpmRetryRunId(42), true)
  for (const invalid of [0, -1, 1.5, Number.NaN, Infinity, '1', null]) {
    assert.equal(isNpmRetryRunId(invalid), false)
  }

  assert.equal(isNpmRetryTimestamp(0), true)
  assert.equal(isNpmRetryTimestamp(1_700_000_000), true)
  for (const invalid of [-1, 1.5, Number.NaN, Infinity, '0', null]) {
    assert.equal(isNpmRetryTimestamp(invalid), false)
  }
})

test('npmPublishRetryDelay computes exponential backoff capped at 30000ms', () => {
  assert.equal(npmPublishRetryDelay(0), 2000)
  assert.equal(npmPublishRetryDelay(1), 2000)
  assert.equal(npmPublishRetryDelay(2), 4000)
  assert.equal(npmPublishRetryDelay(3), 8000)
  assert.equal(npmPublishRetryDelay(4), 16_000)
  assert.equal(npmPublishRetryDelay(5), 30_000)
  assert.equal(npmPublishRetryDelay(6), 30_000)
})
