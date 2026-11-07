import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import type { NpmPublishRetryState } from './journal.mts'

export const NPM_PUBLISH_MAX_ATTEMPTS = 6
export const NPM_SCAN_MAX_RERUNS = 3
export type NpmPublishRetryOperation =
  | 'finalize'
  | 'scan-rerun-inspect'
  | 'scan-rerun-observe'

export function isNpmPublishRetryOperation(
  value: unknown,
): value is NpmPublishRetryOperation {
  return (
    value === 'finalize' ||
    value === 'scan-rerun-inspect' ||
    value === 'scan-rerun-observe'
  )
}

export function hasValidNpmPublishRetries(
  value: unknown,
): value is
  | Partial<Record<NpmPublishRetryOperation, NpmPublishRetryState>>
  | undefined {
  return (
    value === undefined ||
    (isPlainObject(value) &&
      Object.entries(value).every(
        ([operation, state]) =>
          isNpmPublishRetryOperation(operation) &&
          isNpmPublishRetryState(state),
      ))
  )
}

export function isNpmPublishRetryState(
  value: unknown,
): value is NpmPublishRetryState {
  if (!isPlainObject(value)) {
    return false
  }
  const attempts = value['attempts']
  const nextRetryAt = value['nextRetryAt']
  const lastCode = value['lastCode']
  const state = value['state']
  return (
    typeof attempts === 'number' &&
    Number.isSafeInteger(attempts) &&
    attempts >= 1 &&
    attempts <= NPM_PUBLISH_MAX_ATTEMPTS &&
    typeof nextRetryAt === 'number' &&
    Number.isSafeInteger(nextRetryAt) &&
    nextRetryAt >= 0 &&
    typeof lastCode === 'string' &&
    /^[A-Z][A-Z0-9_]{0,63}$/u.test(lastCode) &&
    (state === 'pending' ||
      state === 'blocked' ||
      (state === 'exhausted' && attempts === NPM_PUBLISH_MAX_ATTEMPTS))
  )
}

export function hasValidNpmScanRerun(
  journal: Record<string, unknown>,
): boolean {
  const count = journal['scanRerunCount']
  const intent = journal['scanRerunIntent']
  if (
    count !== undefined &&
    (typeof count !== 'number' ||
      !Number.isSafeInteger(count) ||
      count < 0 ||
      count > NPM_SCAN_MAX_RERUNS)
  ) {
    return false
  }
  if (intent === undefined) {
    return true
  }
  return (
    isPlainObject(intent) &&
    isNpmRetryRunId(intent['runId']) &&
    intent['runId'] === journal['scanRunId'] &&
    isNpmRetryRunId(intent['fromAttempt']) &&
    isNpmRetryTimestamp(intent['requestedAt']) &&
    typeof intent['headSha'] === 'string' &&
    /^[a-f\d]{40}$/iu.test(intent['headSha']) &&
    typeof count === 'number' &&
    count > 0
  )
}

export function isNpmRetryRunId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function isNpmRetryTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function npmPublishRetryDelay(attempts: number): number {
  return Math.min(2000 * 2 ** Math.max(0, attempts - 1), 30_000)
}
