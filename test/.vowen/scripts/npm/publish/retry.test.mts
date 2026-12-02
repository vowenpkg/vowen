import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  readNpmPublishJournal,
  writeNpmPublishJournal,
} from '../../../../../.vowen/scripts/npm/publish/journal.mts'
import type { NpmPublishJournal } from '../../../../../.vowen/scripts/npm/publish/journal.mts'
import {
  NpmPublishRetryError,
  assertNpmPublishRetryActive,
  attemptNpmPublishRetry,
  classifyNpmPublishRetryError,
  createNpmPublishRetryContext,
  failNpmPublishRetry,
  npmPublishHttpStatus,
  prepareNpmPublishRetry,
  runNpmPublishRetry,
  scheduleNpmPublishRetry,
} from '../../../../../.vowen/scripts/npm/publish/retry.mts'
import type { NpmPublishRetryOperation } from '../../../../../.vowen/scripts/npm/publish/retry-state.mts'

const COORDINATOR_ID = '11111111-1111-4111-8111-111111111111'
const SPEC_HASH = 'a'.repeat(64)

function makeJournal(
  overrides: Partial<NpmPublishJournal> = {},
): NpmPublishJournal {
  return {
    schemaVersion: 1,
    repository: 'owner/repo',
    taskName: 'publish',
    coordinatorId: COORDINATOR_ID,
    specHash: SPEC_HASH,
    ref: 'refs/heads/main',
    baselineRunIds: [1],
    distTag: 'latest',
    ...overrides,
  }
}

function withTempJournal(
  t: test.TestContext,
  journal?: NpmPublishJournal,
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-publish-retry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  if (journal) {
    writeNpmPublishJournal(dir, journal)
  }
  return dir
}

function silenceStreams(t: test.TestContext): {
  stdout: string[]
  stderr: string[]
} {
  const stdout: string[] = []
  const stderr: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: unknown) => {
    stdout.push(String(chunk))
    return true
  })
  t.mock.method(process.stderr, 'write', (chunk: unknown) => {
    stderr.push(String(chunk))
    return true
  })
  return { stdout, stderr }
}

test('NpmPublishRetryError normalizes invalid codes and clears retryable flag', () => {
  const valid = new NpmPublishRetryError('HTTP_503', { retryable: true })
  assert.equal(valid.code, 'HTTP_503')
  assert.equal(valid.retryable, true)
  assert.equal(valid.message, 'Npm publish follow-up failed: HTTP_503.')

  const invalid = new NpmPublishRetryError('bad_code', { retryable: true })
  assert.equal(invalid.code, 'UNKNOWN')
  assert.equal(invalid.retryable, false)
})

test('npmPublishHttpStatus extracts valid HTTP status from fields or stdout Buffer', () => {
  assert.equal(npmPublishHttpStatus({ statusCode: 502 }), 502)
  assert.equal(npmPublishHttpStatus({ status: 429 }), 429)
  assert.equal(npmPublishHttpStatus({ response: { status: 408 } }), 408)
  assert.equal(npmPublishHttpStatus({ statusCode: 99 }), undefined)
  assert.equal(npmPublishHttpStatus({ statusCode: 600 }), undefined)
  assert.equal(npmPublishHttpStatus({ status: 200.5 }), undefined)
  assert.equal(npmPublishHttpStatus({ status: '500' }), undefined)

  assert.equal(
    npmPublishHttpStatus({
      stdout: Buffer.from(
        'HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0',
      ),
    }),
    503,
  )
  assert.equal(
    npmPublishHttpStatus({ stdout: Buffer.from('HTTP/2 429\nretry-after: 1') }),
    429,
  )
  assert.equal(
    npmPublishHttpStatus({ stdout: Buffer.from('not an http response') }),
    undefined,
  )
  assert.equal(npmPublishHttpStatus({ stdout: 'HTTP/1.1 500' }), undefined)
})

test('classifyNpmPublishRetryError classifies network, HTTP, coded, nested, and unknown errors', () => {
  const direct = new NpmPublishRetryError('EPIPE', { retryable: true })
  assert.equal(classifyNpmPublishRetryError(direct), direct)

  const wrapped = { cause: direct }
  assert.equal(classifyNpmPublishRetryError(wrapped), direct)

  const netErr = classifyNpmPublishRetryError({ code: 'ETIMEDOUT' })
  assert.equal(netErr.code, 'ETIMEDOUT')
  assert.equal(netErr.retryable, true)

  const http429 = classifyNpmPublishRetryError({ status: 429 })
  assert.equal(http429.code, 'HTTP_429')
  assert.equal(http429.retryable, true)

  const http404 = classifyNpmPublishRetryError({ statusCode: 404 })
  assert.equal(http404.code, 'HTTP_404')
  assert.equal(http404.retryable, false)

  const coded = classifyNpmPublishRetryError({ code: 'EACCES' })
  assert.equal(coded.code, 'EACCES')
  assert.equal(coded.retryable, false)

  const deep = {
    cause: { cause: { cause: { cause: { code: 'ETIMEDOUT' } } } },
  }
  assert.equal(classifyNpmPublishRetryError(deep).code, 'UNKNOWN')

  assert.equal(classifyNpmPublishRetryError('string-error').code, 'UNKNOWN')
  assert.equal(classifyNpmPublishRetryError(null).code, 'UNKNOWN')
  assert.equal(
    classifyNpmPublishRetryError({ cause: 'primitive' }).code,
    'UNKNOWN',
  )
})

test('createNpmPublishRetryContext validates operation, journal presence, and identity changes', t => {
  const missingDir = withTempJournal(t)
  assert.throws(
    () => createNpmPublishRetryContext(missingDir, 'finalize', {}),
    error =>
      error instanceof NpmPublishRetryError && error.code === 'JOURNAL_MISSING',
  )

  const dir = withTempJournal(t, makeJournal())
  assert.throws(
    () =>
      createNpmPublishRetryContext(
        dir,
        'invalid-op' as NpmPublishRetryOperation,
        {},
      ),
    error =>
      error instanceof NpmPublishRetryError &&
      error.code === 'RETRY_OPERATION_INVALID',
  )

  const fresh = createNpmPublishRetryContext(dir, 'finalize', {})
  assert.equal(fresh.attempts, 0)
  assert.equal(fresh.lastCode, 'IN_FLIGHT')
  assert.equal(fresh.now, Date.now)

  // Retain sibling retries when clearing one operation.
  writeNpmPublishJournal(
    dir,
    makeJournal({
      retries: {
        finalize: {
          attempts: 2,
          nextRetryAt: 5000,
          lastCode: 'ETIMEDOUT',
          state: 'pending',
        },
        'scan-rerun-inspect': {
          attempts: 1,
          nextRetryAt: 0,
          lastCode: 'HTTP_403',
          state: 'blocked',
        },
      },
    }),
  )
  const pendingCtx = createNpmPublishRetryContext(dir, 'finalize', {
    now: () => 1000,
  })
  assert.equal(pendingCtx.attempts, 2)
  assert.equal(pendingCtx.lastCode, 'ETIMEDOUT')

  const blockedCtx = createNpmPublishRetryContext(dir, 'scan-rerun-inspect', {})
  assert.equal(blockedCtx.attempts, 0)
  assert.equal(blockedCtx.lastCode, 'HTTP_403')

  pendingCtx.persist(undefined)
  const afterClear = readNpmPublishJournal(dir)
  assert.equal(afterClear?.retries?.finalize, undefined)
  assert.ok(afterClear?.retries?.['scan-rerun-inspect'])

  // Identity change guard when persisting.
  writeNpmPublishJournal(
    dir,
    makeJournal({ coordinatorId: '22222222-2222-4222-8222-222222222222' }),
  )
  assert.throws(
    () => pendingCtx.persist(undefined),
    error =>
      error instanceof NpmPublishRetryError &&
      error.code === 'JOURNAL_IDENTITY_CHANGED',
  )
})

test('assertNpmPublishRetryActive and prepareNpmPublishRetry handle abort, exhaustion, reconcile, and waiting', async t => {
  const dir = withTempJournal(
    t,
    makeJournal({
      retries: {
        finalize: {
          attempts: 6,
          nextRetryAt: 0,
          lastCode: 'ETIMEDOUT',
          state: 'exhausted',
        },
      },
    }),
  )

  const abortController = new AbortController()
  abortController.abort()
  const abortedCtx = createNpmPublishRetryContext(dir, 'finalize', {
    signal: abortController.signal,
  })
  assert.throws(
    () => assertNpmPublishRetryActive(abortedCtx),
    error =>
      error instanceof NpmPublishRetryError && error.code === 'ABORT_ERR',
  )

  // Exhausted with reconcile returning value clears retry state.
  const exhaustedCtx = createNpmPublishRetryContext(dir, 'finalize', {})
  const reconciled = await prepareNpmPublishRetry(exhaustedCtx, {
    reconcile: async () => ({ value: 'recovered' }),
  })
  assert.deepEqual(reconciled, { value: 'recovered' })
  assert.equal(readNpmPublishJournal(dir)?.retries, undefined)

  // Exhausted without reconcile throws RETRY_EXHAUSTED and keeps exhausted state.
  writeNpmPublishJournal(
    dir,
    makeJournal({
      retries: {
        finalize: {
          attempts: 6,
          nextRetryAt: 0,
          lastCode: 'ETIMEDOUT',
          state: 'exhausted',
        },
      },
    }),
  )
  const exhaustedCtx2 = createNpmPublishRetryContext(dir, 'finalize', {})
  await assert.rejects(
    () => prepareNpmPublishRetry(exhaustedCtx2, {}),
    error =>
      error instanceof NpmPublishRetryError && error.code === 'RETRY_EXHAUSTED',
  )
  assert.equal(
    readNpmPublishJournal(dir)?.retries?.finalize?.state,
    'exhausted',
  )

  // Pending with future nextRetryAt waits via custom wait, and also exercises default waitForRetry.
  const now = 1000
  writeNpmPublishJournal(
    dir,
    makeJournal({
      retries: {
        finalize: {
          attempts: 1,
          nextRetryAt: 2500,
          lastCode: 'ETIMEDOUT',
          state: 'pending',
        },
      },
    }),
  )
  const waitingCtx = createNpmPublishRetryContext(dir, 'finalize', {
    now: () => now,
  })
  let waitedMs: number | undefined
  assert.equal(
    await prepareNpmPublishRetry(waitingCtx, {
      wait: async ms => {
        waitedMs = ms
      },
    }),
    undefined,
  )
  assert.equal(waitedMs, 1500)

  // Default waitForRetry with a tiny delay.
  writeNpmPublishJournal(
    dir,
    makeJournal({
      retries: {
        finalize: {
          attempts: 1,
          nextRetryAt: 1005,
          lastCode: 'ETIMEDOUT',
          state: 'pending',
        },
      },
    }),
  )
  const shortWaitCtx = createNpmPublishRetryContext(dir, 'finalize', {
    now: () => now,
  })
  assert.equal(await prepareNpmPublishRetry(shortWaitCtx, {}), undefined)
})

test('attemptNpmPublishRetry, scheduleNpmPublishRetry, and failNpmPublishRetry update state and log', async t => {
  const streams = silenceStreams(t)
  const dir = withTempJournal(t, makeJournal())
  const ctx = createNpmPublishRetryContext(dir, 'finalize', {
    now: () => 5000,
  })

  const ok = await attemptNpmPublishRetry(ctx, async () => 'done')
  assert.equal(ok.value, 'done')
  assert.equal(ctx.attempts, 1)

  await assert.rejects(
    () =>
      attemptNpmPublishRetry(ctx, async () => {
        throw { code: 'ECONNRESET' }
      }),
    error =>
      error instanceof NpmPublishRetryError && error.code === 'ECONNRESET',
  )
  assert.equal(ctx.attempts, 2)

  // Retryable failure schedules retry and logs.
  const delayMs = scheduleNpmPublishRetry(ctx, { code: 'ECONNRESET' })
  assert.equal(delayMs, 4000)
  assert.equal(readNpmPublishJournal(dir)?.retries?.finalize?.state, 'pending')
  assert.match(streams.stdout.join(''), /npm follow-up: finalize retry 2\/5/u)

  // Non-retryable failure blocks and returns false.
  assert.equal(scheduleNpmPublishRetry(ctx, { status: 403 }), false)
  assert.equal(readNpmPublishJournal(dir)?.retries?.finalize?.state, 'blocked')

  // Abort error returns false without persisting.
  assert.equal(
    scheduleNpmPublishRetry(
      ctx,
      new NpmPublishRetryError('ABORT_ERR', { retryable: false }),
    ),
    false,
  )

  // failNpmPublishRetry with attempts === 0 skips persist and logs fail.
  const zeroCtx = createNpmPublishRetryContext(dir, 'scan-rerun-observe', {
    now: () => 5000,
  })
  assert.throws(
    () => failNpmPublishRetry(zeroCtx, { status: 400 }),
    error => error instanceof NpmPublishRetryError && error.code === 'HTTP_400',
  )
  assert.equal(
    readNpmPublishJournal(dir)?.retries?.['scan-rerun-observe'],
    undefined,
  )
  assert.match(streams.stderr.join(''), /npm publish remains incomplete/u)

  // failNpmPublishRetry at max attempts with retryable error persists exhausted.
  ctx.attempts = 6
  assert.throws(
    () => failNpmPublishRetry(ctx, { code: 'ETIMEDOUT' }),
    error =>
      error instanceof NpmPublishRetryError && error.code === 'ETIMEDOUT',
  )
  assert.equal(
    readNpmPublishJournal(dir)?.retries?.finalize?.state,
    'exhausted',
  )

  // failNpmPublishRetry with ABORT_ERR rethrows directly.
  assert.throws(
    () =>
      failNpmPublishRetry(
        ctx,
        new NpmPublishRetryError('ABORT_ERR', { retryable: false }),
      ),
    error =>
      error instanceof NpmPublishRetryError && error.code === 'ABORT_ERR',
  )
})

test('runNpmPublishRetry orchestrates reconciliation, retries, failure, and abort', async t => {
  silenceStreams(t)

  // 1. Reconciles when already exhausted.
  const dir1 = withTempJournal(
    t,
    makeJournal({
      retries: {
        finalize: {
          attempts: 6,
          nextRetryAt: 0,
          lastCode: 'ETIMEDOUT',
          state: 'exhausted',
        },
      },
    }),
  )
  const reconciledValue = await runNpmPublishRetry(
    dir1,
    'finalize',
    async () => 'should-not-run',
    { reconcile: async () => ({ value: 'from-reconcile' }) },
  )
  assert.equal(reconciledValue, 'from-reconcile')

  // 2. Retries transient error via real pRetry with short delay override and clears state.
  const dir2 = withTempJournal(t, makeJournal())
  let calls = 0
  const result = await runNpmPublishRetry(
    dir2,
    'finalize',
    async () => {
      calls += 1
      if (calls === 1) {
        throw { code: 'ETIMEDOUT' }
      }
      return 'published'
    },
    {
      retry: async (cb, opts) => {
        try {
          return await cb()
        } catch (err) {
          opts.onRetry?.(0, err, 0)
          return await cb()
        }
      },
    },
  )
  assert.equal(result, 'published')
  assert.equal(calls, 2)
  assert.equal(readNpmPublishJournal(dir2)?.retries, undefined)

  // 3. When retry helper returns undefined, ABORT_ERR is thrown.
  const dir3 = withTempJournal(t, makeJournal())
  await assert.rejects(
    () =>
      runNpmPublishRetry(dir3, 'finalize', async () => 'x', {
        retry: async () => undefined,
      }),
    error =>
      error instanceof NpmPublishRetryError && error.code === 'ABORT_ERR',
  )

  // 4. Non-retryable failure propagates via failNpmPublishRetry and persists blocked.
  const dir4 = withTempJournal(t, makeJournal())
  await assert.rejects(
    () =>
      runNpmPublishRetry(dir4, 'finalize', async () => {
        throw { status: 401 }
      }),
    error => error instanceof NpmPublishRetryError && error.code === 'HTTP_401',
  )
  assert.equal(readNpmPublishJournal(dir4)?.retries?.finalize?.state, 'blocked')
})
