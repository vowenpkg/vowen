import {
  LEDGER_RECOVERY_SHA1_RE,
  LEDGER_RECOVERY_SHA256_RE,
  ledgerRecoveryObject,
  ledgerRecoveryTimestamp,
  LEGACY_LEDGER_PACK,
  LEGACY_LEDGER_SOURCE_SHA256,
} from './recovery-evidence.mts'
import type { LedgerRecoveryEvidence } from './recovery-evidence.mts'

export function parseLedgerRecoveryReceipt(
  value: unknown,
  repository: string,
): {
  recordedAt: string
  evidence: LedgerRecoveryEvidence
} {
  const receipt = ledgerRecoveryObject(value)
  const evidence = ledgerRecoveryObject(receipt['evidence'])
  ledgerRecoveryTimestamp(receipt['recordedAt'])
  ledgerRecoveryTimestamp(evidence['failedAt'])
  ledgerRecoveryTimestamp(evidence['rulesetCreatedAt'])
  const ids = ['repositoryId', 'rulesetId', 'rulesetVersionId', 'failedSuiteId']
  if (
    typeof evidence['repository'] !== 'string' ||
    evidence['repository'].toLowerCase() !== repository.toLowerCase() ||
    ids.some(
      key =>
        typeof evidence[key] !== 'number' ||
        !Number.isSafeInteger(evidence[key]) ||
        Number(evidence[key]) < 1,
    ) ||
    evidence['sourcePack'] !== LEGACY_LEDGER_PACK ||
    evidence['sourceSha256'] !== LEGACY_LEDGER_SOURCE_SHA256 ||
    typeof evidence['failedSha'] !== 'string' ||
    !LEDGER_RECOVERY_SHA1_RE.test(evidence['failedSha']) ||
    typeof evidence['logSha256'] !== 'string' ||
    !LEDGER_RECOVERY_SHA256_RE.test(evidence['logSha256'])
  ) {
    throw new Error(
      'Release ledger recovery receipt does not match its reconstructed setup.',
    )
  }
  return {
    recordedAt: String(receipt['recordedAt']),
    evidence: {
      repository: evidence['repository'],
      repositoryId: Number(evidence['repositoryId']),
      rulesetId: Number(evidence['rulesetId']),
      rulesetVersionId: Number(evidence['rulesetVersionId']),
      failedSuiteId: Number(evidence['failedSuiteId']),
      failedSha: evidence['failedSha'],
      failedAt: String(evidence['failedAt']),
      rulesetCreatedAt: String(evidence['rulesetCreatedAt']),
      sourceSha256: LEGACY_LEDGER_SOURCE_SHA256,
      sourcePack: LEGACY_LEDGER_PACK,
      logSha256: evidence['logSha256'],
    },
  }
}
