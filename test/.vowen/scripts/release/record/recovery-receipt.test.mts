import assert from 'node:assert/strict'
import test from 'node:test'

import {
  LEGACY_LEDGER_PACK,
  LEGACY_LEDGER_SOURCE_SHA256,
} from '../../../../../.vowen/scripts/release/record/recovery-evidence.mts'
import { parseLedgerRecoveryReceipt } from '../../../../../.vowen/scripts/release/record/recovery-receipt.mts'

function makeReceipt(overrides: Record<string, unknown> = {}) {
  return {
    recordedAt: '2026-04-01T00:05:00Z',
    evidence: {
      repository: 'Vowen/vowen',
      repositoryId: 101,
      rulesetId: 202,
      rulesetVersionId: 303,
      failedSuiteId: 404,
      failedSha: 'a'.repeat(40),
      failedAt: '2026-04-01T00:00:10Z',
      rulesetCreatedAt: '2026-04-01T00:00:00Z',
      sourceSha256: LEGACY_LEDGER_SOURCE_SHA256,
      sourcePack: LEGACY_LEDGER_PACK,
      logSha256: 'b'.repeat(64),
      ...overrides,
    },
  }
}

test('parseLedgerRecoveryReceipt returns normalized receipt with case-insensitive repository match', () => {
  const parsed = parseLedgerRecoveryReceipt(makeReceipt(), 'vowen/VOWEN')
  assert.deepEqual(parsed, {
    recordedAt: '2026-04-01T00:05:00Z',
    evidence: {
      repository: 'Vowen/vowen',
      repositoryId: 101,
      rulesetId: 202,
      rulesetVersionId: 303,
      failedSuiteId: 404,
      failedSha: 'a'.repeat(40),
      failedAt: '2026-04-01T00:00:10Z',
      rulesetCreatedAt: '2026-04-01T00:00:00Z',
      sourceSha256: LEGACY_LEDGER_SOURCE_SHA256,
      sourcePack: LEGACY_LEDGER_PACK,
      logSha256: 'b'.repeat(64),
    },
  })
})

test('parseLedgerRecoveryReceipt rejects invalid objects and timestamps', () => {
  assert.throws(
    () => parseLedgerRecoveryReceipt(null, 'Vowen/vowen'),
    /evidence is not an object\./,
  )
  assert.throws(
    () => parseLedgerRecoveryReceipt({ evidence: 'bad' }, 'Vowen/vowen'),
    /evidence is not an object\./,
  )

  const receipt = makeReceipt()
  receipt.recordedAt = 'invalid'
  assert.throws(
    () => parseLedgerRecoveryReceipt(receipt, 'Vowen/vowen'),
    /timestamp is invalid\./,
  )
  assert.throws(
    () =>
      parseLedgerRecoveryReceipt(
        makeReceipt({ failedAt: 'invalid' }),
        'Vowen/vowen',
      ),
    /timestamp is invalid\./,
  )
  assert.throws(
    () =>
      parseLedgerRecoveryReceipt(
        makeReceipt({ rulesetCreatedAt: 'invalid' }),
        'Vowen/vowen',
      ),
    /timestamp is invalid\./,
  )
})

test('parseLedgerRecoveryReceipt rejects mismatched repository, IDs, and hashes', () => {
  const badEvidenceCases: Array<Record<string, unknown>> = [
    { repository: 123 },
    { repository: 'Other/repo' },
    { repositoryId: '101' },
    { rulesetId: 1.5 },
    { rulesetVersionId: 0 },
    { failedSuiteId: -2 },
    { sourcePack: 'wrong-pack' },
    { sourceSha256: 'wrong-sha256' },
    { failedSha: 123 },
    { failedSha: 'not-sha1' },
    { logSha256: 123 },
    { logSha256: 'not-sha256' },
  ]
  for (const overrides of badEvidenceCases) {
    assert.throws(
      () => parseLedgerRecoveryReceipt(makeReceipt(overrides), 'Vowen/vowen'),
      /receipt does not match its reconstructed setup\./,
    )
  }
})
