import type {
  AdminMergeRecoveryRecord,
  AdminPushRecoveryPhase,
  AdminPushRecoveryRecord,
  ExplicitAdminPushRecoveryRecord,
  LegacyAdminPushRecoveryRecord,
} from '../../../../state/db.mts'
import {
  adminPushRecoveryKey,
  isAdminPushRecoveryRecord,
} from '../../../../state/db.mts'
import type { AdminPushRepository } from '../github.mts'
import type { AdminPushDestination, GitResult } from '../git.mts'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import {
  adminProtectionChanges,
  AUDIT_EXEMPTION_PROPERTY,
  sameProtectionValues,
  shouldEnableReviewExemption,
  snapshotProtectionValues,
} from '../../protection/model.mts'
import {
  recoverAdminProtectionRecord,
  restoreAdminProtections,
} from './protection.mts'
import { persistAdminPushCiReceipt } from '../../../workflows/ci-gates/pending.mts'

type PushRecoveryRecord =
  | LegacyAdminPushRecoveryRecord
  | ExplicitAdminPushRecoveryRecord

export interface AdminPushTransactionPorts {
  acquireLock(): { release(): void }
  deleteRecovery(key: string): void
  newOperationId(): string
  patchProperties(properties: Readonly<Record<string, string | null>>): void
  push(config: {
    branch: string
    destination: AdminPushDestination
    expectedRemoteSha: string
    forceWithLease: boolean
    repoRoot: string
    sourceSha: string
  }): GitResult
  readHead(): string
  readBranch(): string
  prepareRepository(): Promise<AdminPushRepository>
  readRemoteSha(
    destination: AdminPushDestination,
    branch: string,
  ): string | undefined
  readPreparationRemoteSha(
    destination: AdminPushDestination,
    branch: string,
  ): Promise<string | undefined>
  readRepository(): AdminPushRepository
  verifyPullRequestProtection(repository: AdminPushRepository): Promise<void>
  readRecovery(key: string): AdminPushRecoveryRecord | undefined
  saveRecovery(record: AdminPushRecoveryRecord): void
  resolveMergeDelivery?(
    record: AdminMergeRecoveryRecord,
  ):
    | { outcome: 'delivered'; mergeSha: string }
    | { outcome: 'not-delivered' | 'unknown' }
  persistMergeFollowup?(
    record: AdminMergeRecoveryRecord,
    mergeSha: string,
  ): void
  verifyPushHead(sourceSha: string): void
}

export interface AdminPushTransactionInput {
  customPropertyExemptionApproval?: string | undefined
  expectedSource?: string | undefined
  expectedRemoteSha?: string | undefined
  expectedRepository?: ExpectedAdminPushRepository | undefined
  destination: AdminPushDestination
  repoRoot: string
}

export interface ExpectedAdminPushRepository {
  readonly host: string
  readonly owner: string
  readonly repo: string
  readonly branch: string
}

export interface AdminPushTransactionOutcome {
  branch: string
  commitDelivered: 'delivered' | 'not-delivered' | 'unknown'
  error?: string | undefined
  protectionsRestored: boolean
  recoveredPreviousOperation: boolean
  sourceSha: string
}

const TEMPORARY_CUSTOMER_PROPERTY = 'temporarily-doesnt-touch-customers'
const EMPTY_REMOTE_SHA = '0'.repeat(40)
const RECOVERABLE_PROPERTIES = [
  TEMPORARY_CUSTOMER_PROPERTY,
  AUDIT_EXEMPTION_PROPERTY,
] as const

export class AdminPushPermissionError extends Error {
  constructor(owner: string, repo: string) {
    super(
      `The authenticated GitHub account is not an administrator. Where: ${owner}/${repo}. Saw: permissions.admin is false. Fix: use the ordinary push process for this repository.`,
    )
    this.name = 'AdminPushPermissionError'
  }
}

// GitHub custom properties use NULL to represent an unset value.
// oxlint-disable-next-line keel/prefer-undefined-over-null -- NULL is the API's unset property state.
function transactionError(error: unknown): string {
  return errorMessage(error)
}

function isValidCommitSha(sha: string): boolean {
  // Git supports SHA-1 and SHA-256 object IDs, each encoded as lowercase hex.
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu.test(sha)
}

function remoteMatchesExpected(
  remoteSha: string | undefined,
  expectedRemoteSha: string,
): boolean {
  return remoteSha === undefined
    ? expectedRemoteSha === EMPTY_REMOTE_SHA
    : remoteSha === expectedRemoteSha
}

function hasValidIdentity(
  record: PushRecoveryRecord,
  destination: AdminPushDestination,
): boolean {
  return (
    typeof record === 'object' &&
    record !== null &&
    typeof record.host === 'string' &&
    typeof record.owner === 'string' &&
    typeof record.repo === 'string' &&
    record.host.toLowerCase() === destination.host.toLowerCase() &&
    record.owner.toLowerCase() === destination.owner.toLowerCase() &&
    record.repo.toLowerCase() === destination.repo.toLowerCase()
  )
}

function hasValidRecoveryProperties(record: PushRecoveryRecord): boolean {
  const originalProperties = record.originalProperties
  return (
    Array.isArray(record.changedProperties) &&
    new Set(record.changedProperties).size ===
      record.changedProperties.length &&
    typeof originalProperties === 'object' &&
    originalProperties !== null &&
    !Array.isArray(originalProperties) &&
    record.changedProperties.every(name =>
      RECOVERABLE_PROPERTIES.includes(
        name as (typeof RECOVERABLE_PROPERTIES)[number],
      ),
    ) &&
    record.changedProperties.every(name =>
      Object.hasOwn(originalProperties, name),
    ) &&
    Object.keys(originalProperties).every(name =>
      record.changedProperties.includes(name),
    ) &&
    Object.values(originalProperties).every(
      value => value === null || typeof value === 'string',
    )
  )
}

function hasValidRecoveryMetadata(record: PushRecoveryRecord): boolean {
  return (
    typeof record.branch === 'string' &&
    record.branch.length > 0 &&
    typeof record.operationId === 'string' &&
    typeof record.pushStarted === 'boolean' &&
    typeof record.auditFallbackUsed === 'boolean' &&
    record.auditFallbackUsed ===
      record.changedProperties.includes(AUDIT_EXEMPTION_PROPERTY) &&
    (record.visibility === 'internal' ||
      record.visibility === 'private' ||
      record.visibility === 'public')
  )
}

function assertRecoveryRecord(
  record: PushRecoveryRecord,
  destination: AdminPushDestination,
): void {
  const validRecord =
    hasValidIdentity(record, destination) &&
    isValidCommitSha(record.sourceSha) &&
    isValidCommitSha(record.expectedRemoteSha) &&
    hasValidRecoveryProperties(record) &&
    hasValidRecoveryMetadata(record)
  if (!validRecord) {
    throw new Error(
      `Admin push recovery record is invalid. Where: ${destination.owner}/${destination.repo}. Saw: its identity or saved values do not match the recovery contract. Fix: inspect the recorded row and restore only the two supported properties by hand before clearing it.`,
    )
  }
}

function withPhase(
  record: PushRecoveryRecord,
  phase: AdminPushRecoveryPhase,
): PushRecoveryRecord {
  return { ...record, phase }
}

function recoveryRecord(config: {
  branch: string
  changedProperties: string[]
  destination: AdminPushDestination
  expectedRemoteSha: string
  operationId: string
  originalProperties: Record<string, string | null>
  phase: AdminPushRecoveryPhase
  pushStarted: boolean
  sourceSha: string
  visibility: 'internal' | 'private' | 'public'
}): PushRecoveryRecord {
  return {
    auditFallbackUsed: config.changedProperties.includes(
      AUDIT_EXEMPTION_PROPERTY,
    ),
    branch: config.branch,
    changedProperties: config.changedProperties,
    expectedRemoteSha: config.expectedRemoteSha,
    kind: 'push',
    host: config.destination.host,
    operationId: config.operationId,
    originalProperties: config.originalProperties,
    owner: config.destination.owner,
    phase: config.phase,
    pushStarted: config.pushStarted,
    repo: config.destination.repo,
    sourceSha: config.sourceSha,
    visibility: config.visibility,
    version: 1,
  }
}

export function assertRepositoryPolicy(
  repository: AdminPushRepository,
): boolean {
  if (!repository.admin) {
    throw new AdminPushPermissionError(repository.owner, repository.repo)
  }
  for (const [name, wanted] of [['ce-projects', 'false']] as const) {
    if (repository.properties[name] !== wanted) {
      throw new Error(
        `Required enterprise baseline is not active. Where: ${repository.owner}/${repository.repo}. Saw: ${name}=${JSON.stringify(repository.properties[name])}. Fix: reconcile the repository custom-property baseline before using admin push.`,
      )
    }
  }
  if (
    repository.properties[AUDIT_EXEMPTION_PROPERTY] !== 'false' &&
    repository.properties[AUDIT_EXEMPTION_PROPERTY] !== 'true'
  ) {
    throw new Error(
      'Repository workflow-audit setting is unset. Where: admin delivery. Saw an unconfigured property; wanted true or false. Fix: configure disable-github-actions-security before delivery.',
    )
  }
  const permanent = repository.properties['doesnt-touch-customers']
  if (permanent !== 'false' && permanent !== 'true') {
    throw new Error(
      `Customer-data classification is unset. Where: ${repository.owner}/${repository.repo}. Saw: doesnt-touch-customers=${JSON.stringify(permanent)}. Fix: set the repository's customer-data classification before using admin push.`,
    )
  }
  const temporary = repository.properties[TEMPORARY_CUSTOMER_PROPERTY]
  const expectedTemporary =
    repository.visibility === 'public' ? 'false' : 'true'
  if (temporary !== expectedTemporary) {
    throw new Error(
      `Temporary customer exemption is outside its baseline. Where: ${repository.owner}/${repository.repo}. Saw: ${TEMPORARY_CUSTOMER_PROPERTY}=${JSON.stringify(temporary)}, wanted ${JSON.stringify(expectedTemporary)}. Fix: reconcile the baseline or recover an earlier interrupted push.`,
    )
  }
  return shouldEnableReviewExemption(repository)
}

function resolvePreviousPush(
  record: PushRecoveryRecord,
  destination: AdminPushDestination,
  ports: AdminPushTransactionPorts,
): 'delivered' | 'not-delivered' | 'unknown' {
  if (!record.pushStarted) {
    return 'not-delivered'
  }
  const remoteSha = ports.readRemoteSha(destination, record.branch)
  if (remoteSha === record.sourceSha) {
    return 'delivered'
  }
  if (remoteMatchesExpected(remoteSha, record.expectedRemoteSha)) {
    return 'not-delivered'
  }
  return 'unknown'
}

function recoverPriorOperation(
  record: PushRecoveryRecord,
  repository: AdminPushRepository,
  destination: AdminPushDestination,
  key: string,
  repoRoot: string,
  ports: AdminPushTransactionPorts,
): {
  outcome: 'delivered' | 'not-delivered' | 'unknown'
  repository: AdminPushRepository
} {
  assertRecoveryRecord(record, destination)
  const restoredRepository = restoreAdminProtections({
    ports,
    record,
    repository,
  })
  let outcome: 'delivered' | 'not-delivered' | 'unknown'
  try {
    outcome = resolvePreviousPush(record, destination, ports)
  } catch (error) {
    ports.saveRecovery(withPhase(record, 'delivery-unknown'))
    throw new Error(
      `Previous admin push protections are restored, but its delivery check failed. Where: ${record.owner}/${record.repo}:${record.branch}. Saw: ${transactionError(error)}. Fix: rerun the command to inspect the remote ref before another push.`,
    )
  }
  if (outcome === 'unknown') {
    ports.saveRecovery(withPhase(record, 'delivery-unknown'))
    throw new Error(
      `Previous admin push protections are restored, but delivery is unresolved. Where: ${record.owner}/${record.repo} ${record.branch}. Saw: remote ref matches neither saved SHA. Fix: resolve the recorded delivery before another admin push.`,
    )
  }
  if (outcome === 'delivered') {
    try {
      persistAdminPushCiReceipt(repoRoot, record.sourceSha, record.branch)
    } catch (error) {
      ports.saveRecovery(withPhase(record, 'delivery-unknown'))
      throw new Error(
        `Previous push ${record.sourceSha} was delivered, but its pending CI receipt could not be persisted. Where: ${record.owner}/${record.repo}:${record.branch}. Saw: ${transactionError(error)}. Fix: restore the local state database and rerun admin push to persist the receipt before recovery clears.`,
      )
    }
  }
  ports.deleteRecovery(key)
  return { outcome, repository: restoredRepository }
}

function formatPushFailure(result: GitResult): string {
  return result.stderr.trim() || `git push exited ${result.code}`
}

function pushCommit(config: {
  branch: string
  destination: AdminPushDestination
  expectedRemoteSha: string
  forceWithLease: boolean
  ports: AdminPushTransactionPorts
  repoRoot: string
  sourceSha: string
}): GitResult {
  try {
    return config.ports.push({
      branch: config.branch,
      destination: config.destination,
      expectedRemoteSha: config.expectedRemoteSha,
      forceWithLease: config.forceWithLease,
      repoRoot: config.repoRoot,
      sourceSha: config.sourceSha,
    })
  } catch (error) {
    return { code: 1, stderr: transactionError(error), stdout: '' }
  }
}

function resolveDeliveryAfterFailure(config: {
  destination: AdminPushDestination
  initialOutcome: 'delivered' | 'not-delivered' | 'unknown'
  ports: AdminPushTransactionPorts
  record: PushRecoveryRecord
}): 'delivered' | 'not-delivered' | 'unknown' {
  if (!config.record.pushStarted || config.initialOutcome !== 'unknown') {
    return config.initialOutcome
  }
  const remoteSha = config.ports.readRemoteSha(
    config.destination,
    config.record.branch,
  )
  if (remoteSha === config.record.sourceSha) {
    return 'delivered'
  }
  return remoteMatchesExpected(remoteSha, config.record.expectedRemoteSha)
    ? 'not-delivered'
    : 'unknown'
}

interface AdminPushContext {
  branch: string
  destination: AdminPushDestination
  expectedRemoteSha: string
  input: AdminPushTransactionInput
  key: string
  priorOperation: 'recovered' | 'none'
  record: PushRecoveryRecord
  repository: AdminPushRepository
  sourceSha: string
}

type AdminPushPreparation =
  | { kind: 'complete'; outcome: AdminPushTransactionOutcome }
  | { kind: 'ready'; context: AdminPushContext }

function preparePushRecord(config: {
  customPropertyExemptionApproval?: string | undefined
  branch: string
  destination: AdminPushDestination
  expectedRemoteSha: string
  needsReviewExemption: boolean
  ports: AdminPushTransactionPorts
  repository: AdminPushRepository
  sourceSha: string
}): PushRecoveryRecord {
  const changedProperties =
    config.customPropertyExemptionApproval ===
    'Allow custom-property exemption bypass'
      ? adminProtectionChanges(config.repository.properties, {
          needsReview:
            config.needsReviewExemption &&
            (config.repository.enterpriseExemptions?.review ?? true),
          needsAudit: config.repository.enterpriseExemptions?.audit,
        })
      : []
  const record = recoveryRecord({
    branch: config.branch,
    changedProperties,
    destination: config.destination,
    expectedRemoteSha: config.expectedRemoteSha,
    operationId: config.ports.newOperationId(),
    originalProperties: snapshotProtectionValues(
      config.repository.properties,
      changedProperties,
    ),
    phase: changedProperties.includes(TEMPORARY_CUSTOMER_PROPERTY)
      ? 'enabling-review-exemption'
      : changedProperties.length > 0
        ? 'enabling-audit-exemption'
        : 'pushing',
    pushStarted: false,
    sourceSha: config.sourceSha,
    visibility: config.repository.visibility,
  })
  return record
}

export function repositoryMatchesDestination(
  repository: AdminPushRepository,
  destination: AdminPushDestination,
): boolean {
  return (
    repository.host.toLowerCase() === destination.host.toLowerCase() &&
    repository.owner.toLowerCase() === destination.owner.toLowerCase() &&
    repository.repo.toLowerCase() === destination.repo.toLowerCase()
  )
}

function repositoryMatchesExpectation(
  repository: AdminPushRepository,
  destination: AdminPushDestination,
  expected: ExpectedAdminPushRepository,
): boolean {
  return (
    expected.host.toLowerCase() === destination.host.toLowerCase() &&
    expected.owner.toLowerCase() === destination.owner.toLowerCase() &&
    expected.repo.toLowerCase() === destination.repo.toLowerCase() &&
    expected.host.toLowerCase() === repository.host.toLowerCase() &&
    expected.owner.toLowerCase() === repository.owner.toLowerCase() &&
    expected.repo.toLowerCase() === repository.repo.toLowerCase() &&
    expected.branch === repository.branch
  )
}

async function readAndRecoverRepository(
  input: AdminPushTransactionInput,
  ports: AdminPushTransactionPorts,
  key: string,
): Promise<{
  priorOperation: 'recovered' | 'none'
  repository: AdminPushRepository
}> {
  const pending = ports.readRecovery(key)
  if (pending && !isAdminPushRecoveryRecord(pending)) {
    const repository = ports.readRepository()
    if (!repositoryMatchesDestination(repository, input.destination)) {
      throw new Error(
        `GitHub repository response does not match origin's push destination. Where: ${input.repoRoot}. Saw: ${repository.owner}/${repository.repo}. Fix: inspect origin's push URL and retry.`,
      )
    }
    const recovered = recoverAdminProtectionRecord({
      key,
      ports: {
        ...ports,
        resolvePushDelivery() {
          return 'unknown'
        },
        resolveMergeDelivery(record) {
          return ports.resolveMergeDelivery?.(record) ?? { outcome: 'unknown' }
        },
        persistMergeFollowup(record, mergeSha) {
          if (!ports.persistMergeFollowup) {
            throw new Error(
              `Previous admin merge ${record.owner}/${record.repo}#${record.pr} was confirmed at ${mergeSha}, but this command cannot persist post-merge CI. Rerun github:admin:merge to finish recovery.`,
            )
          }
          ports.persistMergeFollowup(record, mergeSha)
        },
      },
      record: pending,
      repository,
    })
    if (recovered.delivery === 'unknown') {
      throw new Error(
        `Previous admin merge delivery remains unknown. Where: ${pending.owner}/${pending.repo}#${pending.pr}. Fix: inspect its saved PR receipt before another protected write.`,
      )
    }
    return { priorOperation: 'recovered', repository: recovered.repository }
  }
  let repository = pending
    ? ports.readRepository()
    : await ports.prepareRepository()
  if (!repositoryMatchesDestination(repository, input.destination)) {
    throw new Error(
      `GitHub repository response does not match origin's push destination. Where: ${input.repoRoot}. Saw: ${repository.owner}/${repository.repo}. Fix: inspect origin's push URL and retry.`,
    )
  }
  if (!pending) {
    return { priorOperation: 'none', repository }
  }
  const recovered = recoverPriorOperation(
    pending,
    repository,
    input.destination,
    key,
    input.repoRoot,
    ports,
  )
  repository = recovered.repository
  return { priorOperation: 'recovered', repository }
}

function assertAdminPushForceInput(input: AdminPushTransactionInput): void {
  if (
    input.expectedRemoteSha !== undefined &&
    input.expectedSource === undefined
  ) {
    throw new Error(
      '--force-with-lease requires --expected-source so both branch tips stay pinned.',
    )
  }
  if (
    input.expectedRemoteSha !== undefined &&
    !/^[a-f0-9]{40}$/iu.test(input.expectedRemoteSha)
  ) {
    throw new Error(
      `Invalid expected remote commit. Where: ${input.repoRoot}. Saw: ${JSON.stringify(input.expectedRemoteSha)}; wanted a full commit SHA. Fix: capture the live remote SHA and retry.`,
    )
  }
}

async function prepareAdminPush(
  input: AdminPushTransactionInput,
  ports: AdminPushTransactionPorts,
): Promise<AdminPushPreparation> {
  assertAdminPushForceInput(input)
  let capturedSource: string | undefined
  if (input.expectedSource !== undefined) {
    if (!/^[a-f0-9]{40}$/iu.test(input.expectedSource)) {
      throw new Error(
        `Invalid expected source commit. Where: ${input.repoRoot}. Saw: ${JSON.stringify(input.expectedSource)}; wanted a full commit SHA. Fix: capture HEAD and retry with its full SHA.`,
      )
    }
    capturedSource = ports.readHead()
    if (capturedSource !== input.expectedSource.toLowerCase()) {
      throw new Error(
        `The checkout commit changed before the admin push. Where: ${input.repoRoot}. Saw: HEAD ${capturedSource}; wanted ${input.expectedSource.toLowerCase()}. Fix: inspect the new commit and retry with its captured SHA.`,
      )
    }
  }
  const key = adminPushRecoveryKey(input.destination)
  const current = await readAndRecoverRepository(input, ports, key)
  const repository = current.repository
  if (
    input.expectedRepository &&
    !repositoryMatchesExpectation(
      repository,
      input.destination,
      input.expectedRepository,
    )
  ) {
    throw new Error(
      `Admin push destination changed. Where: ${input.repoRoot}. Saw: ${input.destination.host}/${input.destination.owner}/${input.destination.repo}:${repository.branch}; wanted ${input.expectedRepository.host}/${input.expectedRepository.owner}/${input.expectedRepository.repo}:${input.expectedRepository.branch}. Fix: review the live destination and start a new delivery.`,
    )
  }
  const needsReviewExemption = assertRepositoryPolicy(repository)
  const branch = ports.readBranch()
  const sourceSha = capturedSource ?? ports.readHead()
  const { 0: protection, 1: remote } = await Promise.allSettled([
    Promise.resolve().then(() => ports.verifyPullRequestProtection(repository)),
    Promise.resolve().then(() =>
      ports.readPreparationRemoteSha(input.destination, branch),
    ),
  ])
  if (protection.status === 'rejected') {
    throw protection.reason
  }
  if (remote.status === 'rejected') {
    throw remote.reason
  }
  const expectedRemoteSha = remote.value ?? EMPTY_REMOTE_SHA
  if (input.expectedRemoteSha !== undefined) {
    if (expectedRemoteSha !== input.expectedRemoteSha.toLowerCase()) {
      throw new Error(
        `The remote branch changed before the admin push. Where: ${repository.owner}/${repository.repo}:${branch}. Saw: remote ${expectedRemoteSha}; wanted ${input.expectedRemoteSha.toLowerCase()}. Fix: inspect the new remote tip and retry with its captured SHA.`,
      )
    }
  }
  if (sourceSha === expectedRemoteSha) {
    return {
      kind: 'complete',
      outcome: {
        branch,
        commitDelivered: 'delivered',
        protectionsRestored: true,
        recoveredPreviousOperation: current.priorOperation === 'recovered',
        sourceSha,
      },
    }
  }
  ports.verifyPushHead(sourceSha)
  const record = preparePushRecord({
    customPropertyExemptionApproval: input.customPropertyExemptionApproval,
    branch,
    destination: input.destination,
    expectedRemoteSha,
    needsReviewExemption,
    ports,
    repository,
    sourceSha,
  })
  ports.saveRecovery(record)
  return {
    kind: 'ready',
    context: {
      branch,
      destination: input.destination,
      expectedRemoteSha,
      input,
      key,
      priorOperation: current.priorOperation,
      record,
      repository,
      sourceSha,
    },
  }
}

type PushStart =
  | { kind: 'ready'; record: PushRecoveryRecord }
  | {
      initialOutcome: 'not-delivered' | 'unknown'
      kind: 'failed'
      error: unknown
      record: PushRecoveryRecord
    }

function beginPushAttempt(
  context: AdminPushContext,
  ports: AdminPushTransactionPorts,
): PushStart {
  let record = context.record
  try {
    if (record.changedProperties.length > 0) {
      const expected = Object.fromEntries(
        record.changedProperties.map(name => [name, 'true']),
      )
      ports.patchProperties(expected)
      if (
        !sameProtectionValues(
          ports.readRepository().properties,
          expected,
          record.changedProperties,
        )
      ) {
        throw new Error('GitHub did not confirm the admin delivery exemptions.')
      }
    }
  } catch (error) {
    return {
      error,
      initialOutcome: 'not-delivered',
      kind: 'failed',
      record: withPhase(record, 'restoring'),
    }
  }
  record = { ...withPhase(record, 'pushing'), pushStarted: true }
  try {
    ports.saveRecovery(record)
  } catch (error) {
    return { error, initialOutcome: 'unknown', kind: 'failed', record }
  }
  return { kind: 'ready', record }
}

export async function runAdminPushTransaction(
  input: AdminPushTransactionInput,
  ports: AdminPushTransactionPorts,
): Promise<AdminPushTransactionOutcome> {
  const lock = ports.acquireLock()
  try {
    const prepared = await prepareAdminPush(input, ports)
    if (prepared.kind === 'complete') {
      return prepared.outcome
    }
    const context = prepared.context
    let record = context.record
    let cause: unknown
    let initialOutcome: 'delivered' | 'not-delivered' | 'unknown' =
      'not-delivered'
    let outcome: AdminPushTransactionOutcome | undefined
    try {
      const started = beginPushAttempt(context, ports)
      record = started.record
      if (started.kind === 'failed') {
        cause = started.error
        initialOutcome = started.initialOutcome
      } else {
        record = started.record
        const pushed = pushCommit({
          branch: context.branch,
          destination: context.destination,
          expectedRemoteSha: context.expectedRemoteSha,
          forceWithLease: context.input.expectedRemoteSha !== undefined,
          ports,
          repoRoot: context.input.repoRoot,
          sourceSha: context.sourceSha,
        })
        initialOutcome = pushed.code === 0 ? 'delivered' : 'unknown'
        cause =
          pushed.code === 0 ? undefined : new Error(formatPushFailure(pushed))
      }
    } catch (error) {
      cause = error
      initialOutcome = record.pushStarted ? 'unknown' : 'not-delivered'
    } finally {
      outcome = restoreAfterFailure(
        withPhase(record, 'restoring'),
        cause,
        initialOutcome,
        context.destination,
        context.key,
        context.input.repoRoot,
        ports,
        context.priorOperation,
      )
    }
    if (!outcome) {
      throw new Error(
        'Admin push restoration did not produce a transaction outcome.',
      )
    }
    return outcome
  } finally {
    lock.release()
  }
}

function restoreAfterFailure(
  record: PushRecoveryRecord,
  cause: unknown,
  initialOutcome: 'delivered' | 'not-delivered' | 'unknown',
  destination: AdminPushDestination,
  key: string,
  repoRoot: string,
  ports: AdminPushTransactionPorts,
  priorOperation: 'recovered' | 'none',
): AdminPushTransactionOutcome {
  const recoveredPreviousOperation = priorOperation === 'recovered'
  const sourceSha = record.sourceSha
  const branch = record.branch
  try {
    restoreAdminProtections({
      ports,
      record,
      repository: ports.readRepository(),
    })
  } catch (error) {
    return {
      branch,
      commitDelivered: initialOutcome,
      error: `Push outcome: ${initialOutcome}. Protection restoration is pending: ${transactionError(error)}. The next command must recover settings before another push.`,
      protectionsRestored: false,
      recoveredPreviousOperation,
      sourceSha,
    }
  }

  let outcome: 'delivered' | 'not-delivered' | 'unknown'
  try {
    outcome = resolveDeliveryAfterFailure({
      destination,
      initialOutcome,
      ports,
      record,
    })
  } catch (error) {
    ports.saveRecovery(withPhase(record, 'delivery-unknown'))
    return {
      branch,
      commitDelivered: 'unknown',
      error: `Protection restoration succeeded, but remote delivery could not be inspected: ${transactionError(error)}. The next command must inspect recovery before another push.`,
      protectionsRestored: true,
      recoveredPreviousOperation,
      sourceSha,
    }
  }
  if (outcome === 'unknown') {
    ports.saveRecovery(withPhase(record, 'delivery-unknown'))
    return {
      branch,
      commitDelivered: 'unknown',
      error: `Protection restoration succeeded. Push delivery remains unknown because the remote ref matches neither saved SHA. Resolve ${destination.owner}/${destination.repo}:${branch} before another admin push.`,
      protectionsRestored: true,
      recoveredPreviousOperation,
      sourceSha,
    }
  }
  if (outcome === 'delivered') {
    try {
      persistAdminPushCiReceipt(repoRoot, sourceSha, branch)
    } catch (error) {
      ports.saveRecovery(withPhase(record, 'delivery-unknown'))
      return {
        branch,
        commitDelivered: 'delivered',
        error: `Push was delivered and protections were restored, but the pending CI receipt could not be persisted: ${transactionError(error)}. Recovery remains recorded; restore the local state database and rerun admin push.`,
        protectionsRestored: true,
        recoveredPreviousOperation,
        sourceSha,
      }
    }
  }
  ports.deleteRecovery(key)
  return {
    branch,
    commitDelivered: outcome,
    ...(cause === undefined || outcome === 'delivered'
      ? {}
      : { error: transactionError(cause) }),
    protectionsRestored: true,
    recoveredPreviousOperation,
    sourceSha,
  }
}
