import { isDeepStrictEqual } from 'node:util'
import { rootPath } from '../../registry/shared.mts'
import {
  readInitializationReceipt,
  verifyLocalGenesis,
  writeInitializationReceipt,
} from './genesis.mts'
import type { ReleaseLedgerInitializationReceipt } from './genesis.mts'
import { timestampCouldBeAtOrAfter } from './initialization-timestamp.mts'
import {
  releaseRecordRequest,
  resolveReleaseRecordRepository,
} from './github-request.mts'
import { RELEASE_RECORD_BRANCH } from './model.mts'
import {
  ledgerRecoveryObject,
  ledgerRecoveryPolicy,
} from './recovery-evidence.mts'
import {
  readLedgerRecoveryPages,
  resolveLedgerRecoveryDestination,
  verifyRecoveredLedger,
} from './recovery.mts'
import { pushReleaseLedgerGenesis } from './genesis.mts'

interface FreshProtectionSnapshot {
  rule: Record<string, unknown>
  ruleset: Record<string, unknown>
  versions: unknown[]
}

function isPendingBoundFreshReceipt(
  receipt: ReleaseLedgerInitializationReceipt | undefined,
): receipt is ReleaseLedgerInitializationReceipt {
  return (
    receipt?.state === 'pending' &&
    receipt.freshSetup &&
    receipt.completedSha === undefined &&
    receipt.recovery === undefined &&
    typeof receipt.rulesetId === 'string' &&
    receipt.rulesetId.length > 0 &&
    typeof receipt.rulesetCreatedAt === 'string'
  )
}

export function hasPendingBoundFreshReleaseLedgerReceipt(
  receipt: ReleaseLedgerInitializationReceipt | undefined,
): boolean {
  return isPendingBoundFreshReceipt(receipt)
}

function stringValue(value: unknown): string {
  if (typeof value !== 'string' || !value) {
    throw new Error('Release ledger resume received an invalid string.')
  }
  return value
}

async function readFreshProtectionSnapshot(
  repository: string,
  receipt: ReleaseLedgerInitializationReceipt,
): Promise<FreshProtectionSnapshot> {
  const prefix = `repos/${repository}`
  const repositoryResponse = await releaseRecordRequest(prefix)
  if (repositoryResponse.status !== 200) {
    throw new Error('Fresh release ledger repository identity is invalid.')
  }
  const canonicalRepository = stringValue(
    ledgerRecoveryObject(repositoryResponse.data)['full_name'],
  )
  if (canonicalRepository.toLowerCase() !== repository) {
    throw new Error('Fresh release ledger repository identity is invalid.')
  }
  const listedRules = await readLedgerRecoveryPages(`${prefix}/rulesets`)
  const namedRules = listedRules
    .map(ledgerRecoveryObject)
    .filter(rule => rule['name'] === RELEASE_RECORD_BRANCH)
  if (
    namedRules.length !== 1 ||
    String(namedRules[0]?.['id']) !== receipt.rulesetId
  ) {
    throw new Error(
      'Fresh release ledger receipt does not match one protected ruleset.',
    )
  }
  const rule = namedRules[0]!
  const detailResponse = await releaseRecordRequest(
    `${prefix}/rulesets/${receipt.rulesetId}`,
  )
  if (detailResponse.status !== 200) {
    throw new Error('Fresh release ledger ruleset is unavailable.')
  }
  const ruleset = ledgerRecoveryObject(detailResponse.data)
  const createdAt = stringValue(ruleset['created_at'])
  if (
    ruleset['id'] !== rule['id'] ||
    createdAt !== receipt.rulesetCreatedAt ||
    !timestampCouldBeAtOrAfter(createdAt, receipt.createdAt)
  ) {
    throw new Error(
      'Fresh release ledger protection differs from its initialization receipt.',
    )
  }
  ledgerRecoveryPolicy(ruleset, canonicalRepository)
  const versions = await readLedgerRecoveryPages(
    `${prefix}/rulesets/${receipt.rulesetId}/history`,
  )
  if (versions.length !== 1) {
    throw new Error(
      'Fresh release ledger protection does not have one version.',
    )
  }
  const versionId = ledgerRecoveryObject(versions[0])['version_id']
  if (
    typeof versionId !== 'number' ||
    !Number.isSafeInteger(versionId) ||
    versionId < 1
  ) {
    throw new Error('Fresh release ledger protection history is invalid.')
  }
  return { rule, ruleset, versions }
}

async function readFreshReleaseLedgerRef(
  repository: string,
): Promise<{ status: number; data: unknown }> {
  const response = await releaseRecordRequest(
    `repos/${repository}/git/ref/heads/${RELEASE_RECORD_BRANCH}`,
  )
  if (response.status !== 200 && response.status !== 404) {
    throw new Error('Fresh release ledger ref could not be verified.')
  }
  return response
}

function assertFreshReleaseLedgerRefSha(
  response: { status: number; data: unknown },
  expectedSha: string,
): void {
  if (response.status !== 200) {
    throw new Error('Fresh release ledger ref is missing after creation.')
  }
  const object = ledgerRecoveryObject(
    ledgerRecoveryObject(response.data)['object'],
  )
  if (stringValue(object['sha']) !== expectedSha) {
    throw new Error(
      'Fresh release ledger ref does not match its signed genesis receipt.',
    )
  }
}

function assertFreshReceiptUnchanged(
  repository: string,
  expected: ReleaseLedgerInitializationReceipt,
): void {
  const current = readInitializationReceipt(repository, rootPath)
  if (!isDeepStrictEqual(current, expected)) {
    throw new Error('Fresh release ledger initialization receipt changed.')
  }
}

async function assertFreshProtectionUnchanged(
  repository: string,
  receipt: ReleaseLedgerInitializationReceipt,
  expected: FreshProtectionSnapshot,
): Promise<void> {
  const current = await readFreshProtectionSnapshot(repository, receipt)
  if (!isDeepStrictEqual(current, expected)) {
    throw new Error('Fresh release ledger protection changed during resume.')
  }
}

async function assertFreshDestinationUnchanged(
  repository: string,
  expectedDestination: string,
): Promise<void> {
  const origin = await resolveReleaseRecordRepository()
  const destination = await resolveLedgerRecoveryDestination(repository)
  if (
    origin.toLowerCase() !== repository ||
    destination !== expectedDestination
  ) {
    throw new Error('Fresh release ledger origin changed during resume.')
  }
}

async function pushFreshReleaseLedgerGenesis(
  repository: string,
  receipt: ReleaseLedgerInitializationReceipt,
  destination: string,
): Promise<{ status: number; data: unknown }> {
  try {
    await pushReleaseLedgerGenesis(repository, receipt.sha, destination, {
      repositoryPath: rootPath,
    })
  } catch (error) {
    const raced = await readFreshReleaseLedgerRef(repository)
    if (raced.status === 404) {
      throw error
    }
    assertFreshReleaseLedgerRefSha(raced, receipt.sha)
    return raced
  }
  const created = await readFreshReleaseLedgerRef(repository)
  assertFreshReleaseLedgerRefSha(created, receipt.sha)
  return created
}

export async function resumeFreshReleaseLedgerInitialization(
  repository: string,
): Promise<boolean> {
  const normalizedRepository = repository.toLowerCase()
  const receipt = readInitializationReceipt(normalizedRepository, rootPath)
  if (!isPendingBoundFreshReceipt(receipt)) {
    return false
  }
  const origin = await resolveReleaseRecordRepository()
  const destination =
    await resolveLedgerRecoveryDestination(normalizedRepository)
  if (origin.toLowerCase() !== normalizedRepository) {
    throw new Error('Fresh release ledger origin differs from its receipt.')
  }
  await verifyLocalGenesis(normalizedRepository, receipt.sha, rootPath)
  const protection = await readFreshProtectionSnapshot(
    normalizedRepository,
    receipt,
  )
  const existing = await readFreshReleaseLedgerRef(normalizedRepository)
  let verifiedRef = existing
  if (existing.status === 200) {
    assertFreshReleaseLedgerRefSha(existing, receipt.sha)
  } else {
    assertFreshReceiptUnchanged(normalizedRepository, receipt)
    await assertFreshProtectionUnchanged(
      normalizedRepository,
      receipt,
      protection,
    )
    await assertFreshDestinationUnchanged(normalizedRepository, destination)
    await verifyLocalGenesis(normalizedRepository, receipt.sha, rootPath)
    verifiedRef = await pushFreshReleaseLedgerGenesis(
      normalizedRepository,
      receipt,
      destination,
    )
  }
  assertFreshReleaseLedgerRefSha(verifiedRef, receipt.sha)
  await verifyRecoveredLedger(
    normalizedRepository,
    receipt.sha,
    verifiedRef.data,
  )
  await assertFreshProtectionUnchanged(
    normalizedRepository,
    receipt,
    protection,
  )
  assertFreshReceiptUnchanged(normalizedRepository, receipt)
  await assertFreshDestinationUnchanged(normalizedRepository, destination)
  writeInitializationReceipt(
    { ...receipt, state: 'completed', completedSha: receipt.sha },
    rootPath,
  )
  return true
}
