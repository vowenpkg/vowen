import { setTimeout as delay } from 'node:timers/promises'
import { Buffer } from 'node:buffer'

import { pRetry } from '@fleet/lib-stable/promises/retry'
import { getScriptLogger } from '../../process/script-output.mts'

import { readNpmPublishJournal, writeNpmPublishJournal } from './journal.mts'
import type { NpmPublishJournal, NpmPublishRetryState } from './journal.mts'
import {
  isNpmPublishRetryOperation,
  NPM_PUBLISH_MAX_ATTEMPTS as MAX_ATTEMPTS,
  npmPublishRetryDelay as retryDelay,
} from './retry-state.mts'
import type { NpmPublishRetryOperation } from './retry-state.mts'

const NETWORK_CODES = new Set([
  'EAI_AGAIN',
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETDOWN',
  'ENETRESET',
  'ENETUNREACH',
  'EPIPE',
  'ETIMEDOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
])

export class NpmPublishRetryError extends Error {
  readonly code: string
  readonly retryable: boolean

  constructor(code: string, config: ErrorOptions & { retryable: boolean }) {
    const options = { __proto__: null, ...config }
    const safeCode = /^[A-Z][A-Z0-9_]{0,63}$/u.test(code) ? code : 'UNKNOWN'
    super(`Npm publish follow-up failed: ${safeCode}.`, options)
    this.code = safeCode
    this.retryable = safeCode === code && options.retryable
  }
}

export interface NpmPublishRetryOptions<T = unknown> {
  reconcile?: (() => Promise<{ value: T } | undefined>) | undefined
  signal?: AbortSignal | undefined
  now?: (() => number) | undefined
  wait?:
    | ((ms: number, signal?: AbortSignal | undefined) => Promise<void>)
    | undefined
  retry?: typeof pRetry | undefined
}

function errorRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : undefined
}

export function classifyNpmPublishRetryError(
  error: unknown,
): NpmPublishRetryError {
  if (error instanceof NpmPublishRetryError) {
    return error
  }
  let current = error
  for (let depth = 0; depth < 4; depth += 1) {
    if (current instanceof NpmPublishRetryError) {
      return current
    }
    const record = errorRecord(current)
    if (!record) {
      break
    }
    const code = record['code']
    if (typeof code === 'string' && NETWORK_CODES.has(code)) {
      return new NpmPublishRetryError(code, { retryable: true, cause: error })
    }
    const status = npmPublishHttpStatus(record)
    if (status !== undefined) {
      return new NpmPublishRetryError(`HTTP_${status}`, {
        retryable: status === 408 || status === 429 || status >= 500,
        cause: error,
      })
    }
    if (typeof code === 'string') {
      return new NpmPublishRetryError(code, { retryable: false, cause: error })
    }
    current = record['cause']
  }
  return new NpmPublishRetryError('UNKNOWN', { retryable: false, cause: error })
}

export function npmPublishHttpStatus(
  record: Record<string, unknown>,
): number | undefined {
  const response = errorRecord(record['response'])
  const status =
    record['statusCode'] ?? record['status'] ?? response?.['status']
  if (
    typeof status === 'number' &&
    Number.isInteger(status) &&
    status >= 100 &&
    status <= 599
  ) {
    return status
  }
  const stdout = record['stdout']
  if (!Buffer.isBuffer(stdout)) {
    return undefined
  }
  const firstLine =
    stdout.subarray(0, 128).toString('utf8').split(/\r?\n/u, 1)[0] ?? ''
  // Read the HTTP version and three-digit status from the protocol header.
  const match = /^HTTP\/\d(?:\.\d)? ([1-5]\d{2})(?:[ \r]|$)/u.exec(firstLine)
  return match ? Number(match[1]) : undefined
}

function readRetryJournal(cwd: string): NpmPublishJournal {
  const journal = readNpmPublishJournal(cwd)
  if (!journal) {
    throw new NpmPublishRetryError('JOURNAL_MISSING', { retryable: false })
  }
  return journal
}

function retryJournalIdentity(journal: NpmPublishJournal): string {
  return JSON.stringify([
    journal.repository.toLowerCase(),
    journal.coordinatorId,
    journal.specHash,
  ])
}

function writeRetryState(
  cwd: string,
  identity: string,
  operation: NpmPublishRetryOperation,
  state: NpmPublishRetryState | undefined,
): void {
  const journal = readRetryJournal(cwd)
  if (retryJournalIdentity(journal) !== identity) {
    throw new NpmPublishRetryError('JOURNAL_IDENTITY_CHANGED', {
      retryable: false,
    })
  }
  const retries = { ...journal.retries }
  if (state) {
    retries[operation] = state
  } else {
    delete retries[operation]
  }
  writeNpmPublishJournal(cwd, {
    ...journal,
    retries: Object.keys(retries).length ? retries : undefined,
  })
}

async function waitForRetry(
  ms: number,
  signal?: AbortSignal | undefined,
): Promise<void> {
  await delay(ms, undefined, { signal })
}

export interface NpmPublishRetryContext {
  operation: NpmPublishRetryOperation
  attempts: number
  lastCode: string
  prior: NpmPublishRetryState | undefined
  now: () => number
  signal: AbortSignal | undefined
  persist: (state: NpmPublishRetryState | undefined) => void
}

export function createNpmPublishRetryContext(
  cwd: string,
  operation: NpmPublishRetryOperation,
  config: Pick<NpmPublishRetryOptions, 'now' | 'signal'>,
): NpmPublishRetryContext {
  const options = { __proto__: null, ...config }
  if (!isNpmPublishRetryOperation(operation)) {
    throw new NpmPublishRetryError('RETRY_OPERATION_INVALID', {
      retryable: false,
    })
  }
  const journal = readRetryJournal(cwd)
  const identity = retryJournalIdentity(journal)
  const prior = journal.retries?.[operation]
  const context = {
    __proto__: null,
    operation,
    attempts: prior?.state === 'blocked' ? 0 : (prior?.attempts ?? 0),
    lastCode: prior?.lastCode ?? 'IN_FLIGHT',
    prior,
    now: options.now ?? Date.now,
    signal: options.signal,
    persist: (state: NpmPublishRetryState | undefined) =>
      writeRetryState(cwd, identity, operation, state),
  }
  return context
}

export function assertNpmPublishRetryActive(
  context: NpmPublishRetryContext,
): void {
  if (context.signal?.aborted) {
    throw new NpmPublishRetryError('ABORT_ERR', { retryable: false })
  }
}

export async function prepareNpmPublishRetry<T>(
  context: NpmPublishRetryContext,
  config: NpmPublishRetryOptions<T>,
): Promise<{ value: T } | undefined> {
  const options = { __proto__: null, ...config }
  assertNpmPublishRetryActive(context)
  const { prior } = context
  if (prior?.state === 'exhausted' || context.attempts >= MAX_ATTEMPTS) {
    const reconciled = await options.reconcile?.()
    if (reconciled !== undefined) {
      context.persist(undefined)
      return reconciled
    }
    context.persist({
      attempts: MAX_ATTEMPTS,
      nextRetryAt: 0,
      lastCode: context.lastCode,
      state: 'exhausted',
    })
    throw new NpmPublishRetryError('RETRY_EXHAUSTED', { retryable: false })
  }
  if (prior?.state === 'pending' && prior.nextRetryAt > context.now()) {
    await (options.wait ?? waitForRetry)(
      Math.max(0, prior.nextRetryAt - context.now()),
      context.signal,
    )
  }
  return undefined
}

export async function attemptNpmPublishRetry<T>(
  context: NpmPublishRetryContext,
  callback: () => Promise<T>,
): Promise<{ value: T }> {
  assertNpmPublishRetryActive(context)
  context.attempts += 1
  context.persist({
    attempts: context.attempts,
    nextRetryAt: context.now() + retryDelay(context.attempts),
    lastCode: context.lastCode,
    state: 'pending',
  })
  try {
    const result = { __proto__: null, value: await callback() }
    return result
  } catch (error) {
    throw classifyNpmPublishRetryError(error)
  }
}

export function scheduleNpmPublishRetry(
  context: NpmPublishRetryContext,
  error: unknown,
): number | false {
  const failure = classifyNpmPublishRetryError(error)
  if (context.signal?.aborted || failure.code === 'ABORT_ERR') {
    return false
  }
  context.lastCode = failure.code
  const waitMs = retryDelay(context.attempts)
  context.persist({
    attempts: context.attempts,
    nextRetryAt: failure.retryable ? context.now() + waitMs : 0,
    lastCode: failure.code,
    state: failure.retryable ? 'pending' : 'blocked',
  })
  if (!failure.retryable) {
    return false
  }
  getScriptLogger().log(
    `npm follow-up: ${context.operation} retry ${context.attempts}/${MAX_ATTEMPTS - 1} in ${waitMs / 1000}s (${failure.code}); continuing the same stage.`,
  )
  return waitMs
}

export function failNpmPublishRetry(
  context: NpmPublishRetryContext,
  error: unknown,
): never {
  const failure = classifyNpmPublishRetryError(error)
  if (context.signal?.aborted || failure.code === 'ABORT_ERR') {
    throw failure
  }
  if (context.attempts > 0) {
    context.persist({
      attempts: context.attempts,
      nextRetryAt: 0,
      lastCode: failure.code,
      state:
        failure.retryable && context.attempts >= MAX_ATTEMPTS
          ? 'exhausted'
          : 'blocked',
    })
  }
  getScriptLogger().fail(
    `npm publish remains incomplete: ${context.operation} (${failure.code}). The release journal retains the stage and retry state.`,
  )
  throw failure
}

export async function runNpmPublishRetry<T>(
  cwd: string,
  operation: NpmPublishRetryOperation,
  callback: () => Promise<T>,
  options: NpmPublishRetryOptions<T> = {},
): Promise<T> {
  const context = createNpmPublishRetryContext(cwd, operation, options)
  const reconciled = await prepareNpmPublishRetry(context, options)
  if (reconciled !== undefined) {
    return reconciled.value
  }
  try {
    const result = await (options.retry ?? pRetry)(
      () => attemptNpmPublishRetry(context, callback),
      {
        retries: MAX_ATTEMPTS - context.attempts - 1,
        baseDelayMs: retryDelay(context.attempts + 1),
        backoffFactor: 2,
        maxDelayMs: 30_000,
        jitter: false,
        signal: context.signal,
        onRetryCancelOnFalse: true,
        onRetryRethrow: true,
        onRetry: (...args) => scheduleNpmPublishRetry(context, args[1]),
      },
    )
    if (!result) {
      throw new NpmPublishRetryError('ABORT_ERR', { retryable: false })
    }
    context.persist(undefined)
    return result.value
  } catch (error) {
    return failNpmPublishRetry(context, error)
  }
}
