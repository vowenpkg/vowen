import { closeSync, openSync, readSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { parseRemoteCiGitHubPushUrl } from '../../ci/gates/remote-target.mts'
import { rootPath, runCapture } from '../../registry/shared.mts'
import {
  createReleaseLedgerGenesis,
  pushReleaseLedgerGenesis,
  readInitializationReceipt,
  verifyLocalGenesis,
  writeInitializationReceipt,
} from './genesis.mts'
import type { ReleaseLedgerInitializationReceipt } from './genesis.mts'
import type { LedgerRecoveryEvidence } from './recovery-evidence.mts'
import { isVerifiedReleaseLedgerGenesis } from './genesis-validation.mts'
import {
  releaseRecordRequest,
  resolveReleaseRecordRepository,
} from './github-request.mts'
import { RELEASE_RECORD_BRANCH } from './model.mts'
import {
  ledgerRecoveryObject,
  ledgerRecoveryPolicy,
  validateLedgerRecoveryEvidence,
  validateLedgerRecoveryLog,
} from './recovery-evidence.mts'

export interface LedgerRecoveryConfig {
  rulesetId: number
  failedSuiteId: number
  failureLog: string
  legacySource: string
  dryRun: boolean
}

export function readLedgerRecoveryFile(
  filename: string,
  maximumBytes: number,
): string {
  const descriptor = openSync(filename, 'r')
  try {
    const buffer = Buffer.alloc(maximumBytes + 1)
    const bytes = readSync(descriptor, buffer, 0, buffer.length, 0)
    if (bytes > maximumBytes) {
      throw new Error('Release ledger recovery input exceeds its size limit.')
    }
    return buffer.toString('utf8', 0, bytes)
  } finally {
    closeSync(descriptor)
  }
}

export async function readLedgerRecoveryPages(
  endpoint: string,
): Promise<unknown[]> {
  const rows: unknown[] = []
  for (let page = 1; page <= 100; page += 1) {
    const response = await releaseRecordRequest(
      `${endpoint}${endpoint.includes('?') ? '&' : '?'}per_page=100&page=${page}`,
    )
    if (
      response.status !== 200 ||
      !Array.isArray(response.data) ||
      response.data.length > 100
    ) {
      throw new Error('Release ledger recovery history listing is incomplete.')
    }
    rows.push(...response.data)
    if (response.data.length < 100) {
      return rows
    }
  }
  throw new Error(
    'Release ledger recovery history exceeds the complete-read limit.',
  )
}

export async function collectLedgerRecoveryEvidence(
  repository: string,
  config: LedgerRecoveryConfig,
  logSha256: string,
  options: { successfulRecoverySha?: string | undefined } = {},
) {
  const recoveryOptions = { __proto__: null, ...options }
  const { successfulRecoverySha } = recoveryOptions
  const opts = { __proto__: null, ...config } as typeof config
  const prefix = `repos/${repository}`
  const repositoryData = ledgerRecoveryObject(
    (await releaseRecordRequest(prefix)).data,
  )
  if (
    repositoryData['full_name'] !== repository ||
    typeof repositoryData['id'] !== 'number'
  ) {
    throw new Error('Release ledger recovery repository identity changed.')
  }
  const rules = await readLedgerRecoveryPages(`${prefix}/rulesets`)
  const named = rules
    .map(ledgerRecoveryObject)
    .filter(rule => rule['name'] === RELEASE_RECORD_BRANCH)
  if (named.length !== 1 || named[0]?.['id'] !== opts.rulesetId) {
    throw new Error('Release ledger recovery protection identity is ambiguous.')
  }
  const ruleset = await releaseRecordRequest(
    `${prefix}/rulesets/${opts.rulesetId}`,
  )
  const versions = await readLedgerRecoveryPages(
    `${prefix}/rulesets/${opts.rulesetId}/history`,
  )
  if (versions.length !== 1) {
    throw new Error('Release ledger recovery protection has changed.')
  }
  const versionId = ledgerRecoveryObject(versions[0])['version_id']
  if (
    typeof versionId !== 'number' ||
    !Number.isSafeInteger(versionId) ||
    versionId < 1
  ) {
    throw new Error('Release ledger recovery version is invalid.')
  }
  const version = await releaseRecordRequest(
    `${prefix}/rulesets/${opts.rulesetId}/history/${versionId}`,
  )
  const suites = await readLedgerRecoveryPages(
    `${prefix}/rulesets/rule-suites?ref=${encodeURIComponent(`refs/heads/${RELEASE_RECORD_BRANCH}`)}&time_period=month`,
  )
  const failedSuite = await releaseRecordRequest(
    `${prefix}/rulesets/rule-suites/${opts.failedSuiteId}`,
  )
  return validateLedgerRecoveryEvidence({
    repository,
    repositoryId: Number(repositoryData['id']),
    rulesetId: opts.rulesetId,
    failedSuiteId: opts.failedSuiteId,
    ruleset: ruleset.data,
    versions,
    version: version.data,
    suites,
    failedSuite: failedSuite.data,
    now: Date.now(),
    logSha256,
    successfulRecoverySha,
  })
}

export async function recoverReleaseLedgerInitialization(
  config: LedgerRecoveryConfig,
) {
  const opts = { __proto__: null, ...config } as typeof config
  const repository = await resolveReleaseRecordRepository()
  const logSha256 = validateLedgerRecoveryLog(
    repository,
    readLedgerRecoveryFile(opts.legacySource, 128 * 1024),
    readLedgerRecoveryFile(opts.failureLog, 64 * 1024),
  )
  const refEndpoint = `repos/${repository}/git/ref/heads/${RELEASE_RECORD_BRANCH}`
  let receipt = readInitializationReceipt(repository.toLowerCase(), rootPath)
  const existing = await releaseRecordRequest(refEndpoint)
  if (existing.status !== 404) {
    await verifyRecoveredLedgerReceipt(repository, receipt, existing.data)
  }
  const evidence = await collectLedgerRecoveryEvidence(
    repository,
    config,
    logSha256,
    {
      successfulRecoverySha: existing.status === 404 ? undefined : receipt?.sha,
    },
  )
  validateRecoveredLedgerReceipt(receipt, evidence)
  if (existing.status !== 404) {
    return resumeRecoveredLedger(repository, receipt, existing.data, {
      dryRun: opts.dryRun,
      evidence,
    })
  }
  if (receipt?.state === 'completed') {
    throw new Error(
      'A completed release ledger is missing; restore its durable history.',
    )
  }
  const destination = await resolveLedgerRecoveryDestination(repository)
  if (opts.dryRun) {
    return {
      __proto__: null,
      recovered: false,
      eligible: true,
      dryRun: true,
      evidence,
    }
  }
  receipt = await ensureLedgerRecoveryCandidate(repository, receipt, evidence)
  await verifyLocalGenesis(repository.toLowerCase(), receipt.sha, rootPath)
  const rechecked = await collectLedgerRecoveryEvidence(
    repository,
    config,
    logSha256,
  )
  if (
    !isDeepStrictEqual(evidence, rechecked) ||
    (await releaseRecordRequest(refEndpoint)).status !== 404
  ) {
    throw new Error(
      'Release ledger recovery evidence changed before branch creation.',
    )
  }
  try {
    await pushReleaseLedgerGenesis(
      repository.toLowerCase(),
      receipt.sha,
      destination,
      { repositoryPath: rootPath },
    )
  } catch {
    const raced = await releaseRecordRequest(refEndpoint)
    if (raced.status === 404) {
      throw new Error(
        'Release ledger recovery creation failed; preserve the pending receipt and retry.',
      )
    }
    await verifyRecoveredLedger(repository, receipt.sha, raced.data)
  }
  await verifyRecoveredLedger(
    repository,
    receipt.sha,
    (await releaseRecordRequest(refEndpoint)).data,
  )
  const finalRule = await releaseRecordRequest(
    `repos/${repository}/rulesets/${opts.rulesetId}`,
  )
  ledgerRecoveryPolicy(finalRule.data, repository)
  const finalVersion = await readLedgerRecoveryPages(
    `repos/${repository}/rulesets/${opts.rulesetId}/history`,
  )
  if (
    finalVersion.length !== 1 ||
    ledgerRecoveryObject(finalVersion[0])['version_id'] !==
      evidence.rulesetVersionId ||
    ledgerRecoveryObject(finalRule.data)['created_at'] !==
      evidence.rulesetCreatedAt
  ) {
    throw new Error(
      'Release ledger recovery protection changed during branch creation.',
    )
  }
  writeInitializationReceipt(
    { ...receipt, state: 'completed', completedSha: receipt.sha },
    rootPath,
  )
  return { __proto__: null, recovered: true, dryRun: false, evidence }
}

export async function verifyRecoveredLedger(
  repository: string,
  sha: string,
  ref: unknown,
): Promise<void> {
  const object = ledgerRecoveryObject(ledgerRecoveryObject(ref)['object'])
  const commit = await releaseRecordRequest(
    `repos/${repository}/git/commits/${sha}`,
  )
  if (
    object['sha'] !== sha ||
    commit.status !== 200 ||
    !isVerifiedReleaseLedgerGenesis(commit.data, sha, repository)
  ) {
    throw new Error(
      'Release ledger recovery branch does not match the signed parentless candidate.',
    )
  }
}

export async function verifyRecoveredLedgerReceipt(
  repository: string,
  receipt: ReleaseLedgerInitializationReceipt | undefined,
  ref: unknown,
): Promise<void> {
  if (!receipt?.recovery) {
    throw new Error(
      'Release ledger recovery found an existing branch without its recovery receipt.',
    )
  }
  await verifyRecoveredLedger(repository, receipt.sha, ref)
}

export function validateRecoveredLedgerReceipt(
  receipt: ReleaseLedgerInitializationReceipt | undefined,
  evidence: LedgerRecoveryEvidence,
): void {
  if (
    receipt &&
    (!receipt.recovery ||
      receipt.freshSetup ||
      !isDeepStrictEqual(receipt.recovery.evidence, evidence))
  ) {
    throw new Error(
      'Release ledger recovery conflicts with an existing initialization receipt.',
    )
  }
}

export async function resumeRecoveredLedger(
  repository: string,
  receipt: ReleaseLedgerInitializationReceipt | undefined,
  ref: unknown,
  config: { dryRun: boolean; evidence: LedgerRecoveryEvidence },
) {
  const { dryRun, evidence } = config
  if (!receipt) {
    throw new Error(
      'Release ledger recovery found an existing branch without its recovery receipt.',
    )
  }
  await verifyRecoveredLedger(repository, receipt.sha, ref)
  if (!dryRun && receipt.state !== 'completed') {
    writeInitializationReceipt(
      { ...receipt, state: 'completed', completedSha: receipt.sha },
      rootPath,
    )
  }
  return { __proto__: null, recovered: true, dryRun, evidence }
}

export async function resolveLedgerRecoveryDestination(
  repository: string,
): Promise<string> {
  const remote = await runCapture(
    'git',
    ['remote', 'get-url', '--push', '--all', 'origin'],
    rootPath,
  )
  // Git prints one push destination per line, with LF or CRLF endings.
  const destinations = remote.stdout.trim().split(/\r?\n/u)
  const destination = destinations[0]
  if (
    remote.code !== 0 ||
    destinations.length !== 1 ||
    !destination ||
    parseRemoteCiGitHubPushUrl(destination)?.toLowerCase() !==
      repository.toLowerCase()
  ) {
    throw new Error(
      'Release ledger recovery push destination differs from its repository.',
    )
  }
  return destination
}

export async function ensureLedgerRecoveryCandidate(
  repository: string,
  existingReceipt: ReleaseLedgerInitializationReceipt | undefined,
  evidence: LedgerRecoveryEvidence,
): Promise<ReleaseLedgerInitializationReceipt> {
  if (existingReceipt) {
    return existingReceipt
  }
  const sha = await createReleaseLedgerGenesis(repository.toLowerCase(), {
    repositoryPath: rootPath,
  })
  const receipt = readInitializationReceipt(repository.toLowerCase(), rootPath)
  if (
    !receipt ||
    receipt.sha !== sha ||
    receipt.freshSetup ||
    receipt.state !== 'pending'
  ) {
    throw new Error('Release ledger recovery candidate receipt is invalid.')
  }
  const recoveredReceipt: ReleaseLedgerInitializationReceipt = {
    ...receipt,
    recovery: { recordedAt: new Date().toISOString(), evidence },
  }
  writeInitializationReceipt(recoveredReceipt, rootPath)
  return recoveredReceipt
}
