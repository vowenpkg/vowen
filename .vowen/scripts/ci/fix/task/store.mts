import { parseCiFixAggregateSnapshot } from './snapshot.mts'
import type {
  CiFixAggregateSnapshot,
  CiFixAppliedOperation,
} from './snapshot.mts'
import type {
  CiFixGithubRequest,
  CiFixGithubResponse,
  CiFixGithubStoreConfig,
  CiFixGithubTransport,
  CiFixStoredSnapshot,
  CiFixStoreOperation,
  CiFixStoreResult,
} from './store/types.mts'
import {
  ciFixGithubContentsEndpoint,
  ciFixGithubRefEndpoint,
  isValidCiFixGithubDestination,
} from './store/destination.mts'

const MAX_SNAPSHOT_BYTES = 256 * 1024
// Git object IDs have 40 SHA-1 or 64 SHA-256 lowercase hexadecimal characters.
const SHA_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u

export function createCiFixGithubStore(
  config: CiFixGithubStoreConfig,
  transport: CiFixGithubTransport,
): {
  read(): Promise<CiFixStoredSnapshot>
  compareAndSwap(
    previous: CiFixStoredSnapshot,
    next: CiFixAggregateSnapshot,
    operation: CiFixStoreOperation,
  ): Promise<CiFixStoreResult>
} {
  validateConfig(config)
  config = { ...config }

  async function compareAndSwap(
    previous: CiFixStoredSnapshot,
    next: CiFixAggregateSnapshot,
    operation: CiFixStoreOperation,
  ): Promise<CiFixStoreResult> {
    let oldSnapshot: CiFixAggregateSnapshot
    let newSnapshot: CiFixAggregateSnapshot
    let previousBlobSha: string
    let stableOperation: CiFixStoreOperation
    try {
      validatePreviousAndOperation(previous, operation)
      previousBlobSha = previous.blobSha
      stableOperation = {
        operationId: operation.operationId,
        requestDigest: operation.requestDigest,
      }
      oldSnapshot = parseCiFixAggregateSnapshot(previous.snapshot)
      newSnapshot = parseCiFixAggregateSnapshot(next)
    } catch (error) {
      return rejected(errorMessage(error))
    }

    const priorResult = await reconcilePriorOperation(
      oldSnapshot,
      stableOperation,
    )
    if (priorResult !== undefined) {
      return priorResult
    }
    try {
      validateCas(oldSnapshot, newSnapshot, stableOperation)
    } catch (error) {
      return rejected(errorMessage(error))
    }

    let current: CiFixStoredSnapshot
    try {
      current = await readVerifiedSnapshot()
    } catch (error) {
      return rejected(errorMessage(error))
    }
    if (current.blobSha !== previousBlobSha) {
      return { status: 'conflict' }
    }
    if (!sameSnapshot(current.snapshot, oldSnapshot)) {
      return { status: 'conflict' }
    }

    return writeAndResolve(previousBlobSha, newSnapshot, stableOperation)
  }

  async function readVerifiedSnapshot(): Promise<CiFixStoredSnapshot> {
    const refResponse = await requestVerified(transport, config, {
      method: 'GET',
      endpoint: ciFixGithubRefEndpoint(config),
    })
    if (refResponse.status !== 200) {
      throw new Error(`branch ref read returned status ${refResponse.status}`)
    }
    const commitSha = readSha(asRecord(refResponse.data)['object'])
    if (commitSha === undefined) {
      throw new Error('branch ref response has no valid commit SHA')
    }
    const contentResponse = await requestVerified(transport, config, {
      method: 'GET',
      endpoint: ciFixGithubContentsEndpoint(config, { ref: commitSha }),
    })
    if (contentResponse.status !== 200) {
      throw new Error(`snapshot read returned status ${contentResponse.status}`)
    }
    return parseContent(contentResponse.data)
  }

  async function reconcile(
    proposed: CiFixAggregateSnapshot,
    operation: CiFixStoreOperation,
  ): Promise<CiFixStoreResult> {
    let reread: CiFixStoredSnapshot
    try {
      reread = await readVerifiedSnapshot()
    } catch {
      return { status: 'unknown' }
    }
    const applied = findOperation(reread.snapshot, operation.operationId)
    if (applied === undefined) {
      return { status: 'unknown' }
    }
    if (applied.requestDigest !== operation.requestDigest) {
      return rejected('operation ID has a different request digest')
    }
    if (applied.appliedRevision < proposed.revision) {
      return { status: 'unknown' }
    }
    return committed({ value: reread, reconciled: true })
  }

  async function reconcilePriorOperation(
    oldSnapshot: CiFixAggregateSnapshot,
    operation: CiFixStoreOperation,
  ): Promise<CiFixStoreResult | undefined> {
    const prior = findOperation(oldSnapshot, operation.operationId)
    if (prior === undefined) {
      return undefined
    }
    if (prior.requestDigest !== operation.requestDigest) {
      return rejected('operation ID has a different request digest')
    }
    let current: CiFixStoredSnapshot
    try {
      current = await readVerifiedSnapshot()
    } catch {
      return { status: 'unknown' }
    }
    const persisted = findOperation(current.snapshot, operation.operationId)
    if (persisted === undefined) {
      return { status: 'conflict' }
    }
    if (persisted.requestDigest !== operation.requestDigest) {
      return rejected('operation ID has a different request digest')
    }
    return committed({ value: current, reconciled: true })
  }

  async function writeAndResolve(
    previousBlobSha: string,
    next: CiFixAggregateSnapshot,
    operation: CiFixStoreOperation,
  ): Promise<CiFixStoreResult> {
    let body: unknown
    try {
      body = createPutBody(config, previousBlobSha, next)
    } catch (error) {
      return rejected(errorMessage(error))
    }
    let response: CiFixGithubResponse
    try {
      response = await requestVerified(transport, config, {
        method: 'PUT',
        endpoint: ciFixGithubContentsEndpoint(config),
        body,
      })
    } catch {
      return reconcile(next, operation)
    }
    if (response.status === 409) {
      return { status: 'conflict' }
    }
    return resolvePutResponse(response, next, operation)
  }

  async function resolvePutResponse(
    response: CiFixGithubResponse,
    next: CiFixAggregateSnapshot,
    operation: CiFixStoreOperation,
  ): Promise<CiFixStoreResult> {
    if (response.status === 422) {
      const result = await reconcile(next, operation)
      return result.status === 'committed'
        ? result
        : rejected('GitHub rejected the snapshot update')
    }
    if (response.status === 200 || response.status === 201) {
      const blobSha = readSha(asRecord(response.data)['content'])
      if (blobSha !== undefined) {
        return committed({
          value: { blobSha, snapshot: next },
          reconciled: false,
        })
      }
      return reconcile(next, operation)
    }
    if (response.status >= 400 && response.status < 500) {
      return rejected(
        `GitHub rejected the snapshot update with status ${response.status}`,
      )
    }
    return reconcile(next, operation)
  }

  return { read: readVerifiedSnapshot, compareAndSwap }
}

function validateConfig(config: CiFixGithubStoreConfig): void {
  if (
    typeof config !== 'object' ||
    config === null ||
    !isValidCiFixGithubDestination(config) ||
    !positive(config.repositoryId) ||
    !positive(config.controllerAppId) ||
    !positive(config.controllerInstallationId)
  ) {
    throw new TypeError('CI task store configuration is invalid')
  }
}

function validateCas(
  oldSnapshot: CiFixAggregateSnapshot,
  newSnapshot: CiFixAggregateSnapshot,
  operation: CiFixStoreOperation,
): void {
  if (newSnapshot.revision !== oldSnapshot.revision + 1) {
    throw new TypeError('next snapshot revision must increment by one')
  }
  const applied = findOperation(newSnapshot, operation.operationId)
  if (
    applied === undefined ||
    applied.requestDigest !== operation.requestDigest ||
    applied.appliedRevision !== newSnapshot.revision
  ) {
    throw new TypeError('next snapshot does not contain the proposed operation')
  }
  const oldOperations = oldSnapshot.operations
  for (let index = 0, { length } = oldOperations; index < length; index += 1) {
    const oldOperation = oldOperations[index]!
    const nextOperation = findOperation(newSnapshot, oldOperation.operationId)
    if (!sameOperation(oldOperation, nextOperation)) {
      throw new TypeError('next snapshot changes a prior operation receipt')
    }
  }
}

function validatePreviousAndOperation(
  previous: CiFixStoredSnapshot,
  operation: CiFixStoreOperation,
): void {
  if (!validSha(previous.blobSha) || !validOperation(operation)) {
    throw new TypeError('previous snapshot or store operation is invalid')
  }
}

function createPutBody(
  config: CiFixGithubStoreConfig,
  oldBlobSha: string,
  snapshot: CiFixAggregateSnapshot,
): unknown {
  const source = JSON.stringify(snapshot)
  return {
    message: 'Update CI task snapshot',
    branch: config.branch,
    sha: oldBlobSha,
    content: Buffer.from(source, 'utf8').toString('base64'),
  }
}

async function requestVerified(
  transport: CiFixGithubTransport,
  config: CiFixGithubStoreConfig,
  request: CiFixGithubRequest,
): Promise<CiFixGithubResponse> {
  const identity = await transport.identity()
  if (
    typeof identity !== 'object' ||
    identity === null ||
    typeof identity.repository !== 'string' ||
    identity.repository.toLowerCase() !== config.repository.toLowerCase() ||
    identity.repositoryId !== config.repositoryId ||
    identity.appId !== config.controllerAppId ||
    identity.installationId !== config.controllerInstallationId
  ) {
    throw new Error(
      'GitHub actor identity does not match the configured controller',
    )
  }
  return transport.request(request)
}

function parseContent(value: unknown): CiFixStoredSnapshot {
  const content = asRecord(value)
  if (
    content['encoding'] !== 'base64' ||
    typeof content['content'] !== 'string'
  ) {
    throw new TypeError('snapshot content must use base64 encoding')
  }
  const blobSha = content['sha']
  if (typeof blobSha !== 'string' || !validSha(blobSha)) {
    throw new TypeError('snapshot content has an invalid blob SHA')
  }
  const base64 = content['content'].replace(/\s+/gu, '')
  if (!validBase64(base64)) {
    throw new TypeError('snapshot content is not valid base64')
  }
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.byteLength > MAX_SNAPSHOT_BYTES) {
    throw new TypeError('snapshot exceeds the 256 KiB store limit')
  }
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  return { blobSha, snapshot: parseCiFixAggregateSnapshot(JSON.parse(source)) }
}

function validBase64(value: string): boolean {
  // Canonical base64 allows only complete quartets and optional terminal padding.
  return (
    value.length > 0 &&
    value.length % 4 === 0 &&
    /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(
      value,
    )
  )
}

function readSha(value: unknown): string | undefined {
  const sha = asRecord(value)['sha']
  return typeof sha === 'string' && validSha(sha) ? sha : undefined
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {}
  }
  return value as Record<string, unknown>
}

function findOperation(
  snapshot: CiFixAggregateSnapshot,
  operationId: string,
): CiFixAppliedOperation | undefined {
  return snapshot.operations.find(
    operation => operation.operationId === operationId,
  )
}

function sameOperation(
  left: CiFixAppliedOperation,
  right: CiFixAppliedOperation | undefined,
): boolean {
  return (
    right !== undefined &&
    left.requestDigest === right.requestDigest &&
    left.appliedRevision === right.appliedRevision
  )
}

function sameSnapshot(
  left: CiFixAggregateSnapshot,
  right: CiFixAggregateSnapshot,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

function validOperation(operation: CiFixStoreOperation): boolean {
  return (
    typeof operation === 'object' &&
    operation !== null &&
    nonempty(operation.operationId) &&
    nonempty(operation.requestDigest)
  )
}

function validSha(value: string): boolean {
  // Git object IDs use 40 SHA-1 or 64 SHA-256 lowercase hexadecimal characters.
  return typeof value === 'string' && SHA_PATTERN.test(value)
}

function positive(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0
}

function nonempty(value: string): boolean {
  return typeof value === 'string' && value.trim().length > 0
}

function committed(config: {
  readonly value: CiFixStoredSnapshot
  readonly reconciled: boolean
}): CiFixStoreResult {
  return { status: 'committed', ...config }
}

function rejected(reason: string): CiFixStoreResult {
  return { status: 'rejected', reason }
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : 'snapshot store operation failed'
}
