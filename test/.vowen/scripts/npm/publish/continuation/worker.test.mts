import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  NPM_CONTINUATION_MAX_STARTS,
  npmContinuationId,
  npmContinuationPath,
  readNpmContinuationState,
  writeNpmContinuationState,
} from '../../../../../../.vowen/scripts/npm/publish/continuation/state.mts'
import type {
  NpmContinuationIdentity,
  NpmContinuationState,
} from '../../../../../../.vowen/scripts/npm/publish/continuation/state.mts'
import {
  runNpmPublishContinuation,
  verifyNpmContinuationIdentity,
} from '../../../../../../.vowen/scripts/npm/publish/continuation/worker.mts'
import {
  npmPublishLockPath,
  writeNpmPublishJournal,
} from '../../../../../../.vowen/scripts/npm/publish/journal.mts'
import type { NpmPublishJournal } from '../../../../../../.vowen/scripts/npm/publish/journal.mts'
import { NpmPublishRetryError } from '../../../../../../.vowen/scripts/npm/publish/retry.mts'
import type { NpmIdentityReport } from '../../../../../../.vowen/scripts/registry/npm/auth-identity.mts'
import { logger } from '../../../../../../.vowen/scripts/registry/shared.mts'

const REPO = 'vowen/test-repo'
const SOURCE_SHA = 'a'.repeat(40)
const SPEC_HASH = 'b'.repeat(64)
const STAGE_ID = '11111111-1111-4111-8111-111111111111'
const COORDINATOR_ID = '22222222-2222-4222-8222-222222222222'

function makeIdentity(
  overrides: Partial<NpmContinuationIdentity> = {},
): NpmContinuationIdentity {
  return {
    repository: REPO,
    sourceSha: SOURCE_SHA,
    packageName: '@vowen/pkg',
    version: '1.2.3',
    stageId: STAGE_ID,
    runId: 101,
    runAttempt: 1,
    coordinatorId: COORDINATOR_ID,
    ...overrides,
  }
}

function makeState(
  overrides: Partial<NpmContinuationState> = {},
): NpmContinuationState {
  const identity = makeIdentity(overrides)
  return {
    ...identity,
    schemaVersion: 1,
    id: overrides.id ?? npmContinuationId(identity),
    state: 'pending',
    starts: 0,
    ...overrides,
  }
}

function makeJournal(
  overrides: Partial<NpmPublishJournal> = {},
): NpmPublishJournal {
  return {
    schemaVersion: 1,
    repository: REPO,
    taskName: 'publish-npm',
    coordinatorId: COORDINATOR_ID,
    specHash: SPEC_HASH,
    ref: 'refs/heads/main',
    baselineRunIds: [100],
    dispatchRunId: 101,
    publishSourceRunAttempt: 1,
    targetVersion: '1.2.3',
    packageName: '@vowen/pkg',
    distTag: 'latest',
    stageId: STAGE_ID,
    stageSha1: 'c'.repeat(40),
    stageSha512: 'd'.repeat(128),
    sourceSha: SOURCE_SHA,
    approved: false,
    published: false,
    ...overrides,
  }
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-continuation-worker-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function okIdentity(
  currentUser = 'alice',
): (name: string) => Promise<NpmIdentityReport> {
  return async () => ({
    ok: true,
    currentUser,
    read: { kind: 'known', names: [currentUser] },
  })
}

test('verifyNpmContinuationIdentity returns ok and throws retryable error when unreachable', async () => {
  const seen: string[] = []
  assert.equal(
    await verifyNpmContinuationIdentity('@vowen/pkg', async name => {
      seen.push(name)
      return {
        ok: true,
        currentUser: 'alice',
        read: { kind: 'known', names: ['alice'] },
      }
    }),
    true,
  )
  assert.deepEqual(seen, ['@vowen/pkg'])

  assert.equal(
    await verifyNpmContinuationIdentity('@vowen/pkg', async () => ({
      ok: false,
      currentUser: 'bob',
      read: { kind: 'known', names: ['alice'] },
    })),
    false,
  )

  await assert.rejects(
    () =>
      verifyNpmContinuationIdentity('@vowen/pkg', async () => ({
        ok: false,
        currentUser: 'alice',
        read: { kind: 'unreachable', detail: 'ETIMEDOUT' },
      })),
    error => {
      assert.ok(error instanceof NpmPublishRetryError)
      assert.equal(error.code, 'NPM_REGISTRY_UNAVAILABLE')
      assert.equal(error.retryable, true)
      return true
    },
  )
})

test('runNpmPublishContinuation rejects invalid continuation IDs', async t => {
  const cwd = makeTempDir(t)
  for (const id of ['not-hex', 'a'.repeat(63), 'A'.repeat(64)]) {
    await assert.rejects(
      () => runNpmPublishContinuation({ cwd, id }),
      /Invalid npm continuation ID\./u,
    )
  }
})

test('runNpmPublishContinuation returns early for missing or terminal saved states', async t => {
  const cwd = makeTempDir(t)
  const missingId = 'e'.repeat(64)
  let lockCalls = 0
  const lock = async <T,>(_dir: string, op: () => Promise<T>) => {
    lockCalls += 1
    return op()
  }

  await runNpmPublishContinuation({ cwd, id: missingId, lock })
  assert.equal(lockCalls, 0)

  for (const terminal of [
    'published',
    'authentication-required',
    'blocked',
  ] as const) {
    const state = makeState({ state: terminal })
    writeNpmContinuationState(cwd, state)
    await runNpmPublishContinuation({ cwd, id: state.id, lock })
  }
  assert.equal(lockCalls, 0)
})

test('runNpmPublishContinuation logs and returns when saved continuation state is unreadable', async t => {
  const cwd = makeTempDir(t)
  const state = makeState()
  const stateFile = npmContinuationPath(cwd, state.id)
  mkdirSync(path.dirname(stateFile), { recursive: true })
  writeFileSync(stateFile, '{not valid json')

  const failMock = t.mock.method(logger, 'fail', () => logger)
  let lockCalls = 0
  await runNpmPublishContinuation({
    cwd,
    id: state.id,
    lock: async (_dir, op) => {
      lockCalls += 1
      return op()
    },
  })

  assert.equal(lockCalls, 0)
  assert.equal(failMock.mock.callCount(), 1)
  assert.match(
    String(failMock.mock.calls[0]?.arguments[0]),
    /Npm continuation state is unreadable/u,
  )
})

test('runNpmPublishContinuation handles lock busy and non-busy lock acquisition failures', async t => {
  const cwd = makeTempDir(t)
  const state = makeState()
  writeNpmContinuationState(cwd, state)

  const lockFile = npmPublishLockPath(cwd)
  mkdirSync(path.dirname(lockFile), { recursive: true })
  writeFileSync(lockFile, `${process.pid}\n`)

  await assert.rejects(
    () => runNpmPublishContinuation({ cwd, id: state.id }),
    error => {
      assert.ok(error instanceof NpmPublishRetryError)
      assert.equal(error.code, 'NPM_PUBLISH_LOCK_BUSY')
      assert.equal(error.retryable, true)
      assert.ok(error.cause instanceof Error)
      return true
    },
  )

  writeFileSync(lockFile, 'not-a-pid\n')
  const failMock = t.mock.method(logger, 'fail', () => logger)
  await runNpmPublishContinuation({ cwd, id: state.id })

  assert.equal(failMock.mock.callCount(), 1)
  assert.match(
    String(failMock.mock.calls[0]?.arguments[0]),
    /could not acquire its publish lock/u,
  )
})

test('runNpmPublishContinuation checks state again after acquiring lock', async t => {
  const cwd = makeTempDir(t)
  const state = makeState()
  writeNpmContinuationState(cwd, state)

  await assert.rejects(
    () =>
      runNpmPublishContinuation({
        cwd,
        id: state.id,
        lock: async (_dir, op) => {
          rmSync(npmContinuationPath(cwd, state.id))
          return op()
        },
      }),
    /Npm continuation is missing or its identity changed\./u,
  )

  const otherState = makeState({ version: '2.0.0' })
  writeNpmContinuationState(cwd, state)
  await assert.rejects(
    () =>
      runNpmPublishContinuation({
        cwd,
        id: state.id,
        lock: async (_dir, op) => {
          writeFileSync(
            npmContinuationPath(cwd, state.id),
            JSON.stringify(otherState),
          )
          return op()
        },
      }),
    /Npm continuation is missing or its identity changed\./u,
  )

  for (const terminal of [
    'published',
    'authentication-required',
    'blocked',
  ] as const) {
    writeNpmContinuationState(cwd, state)
    let finalizeCalls = 0
    await runNpmPublishContinuation({
      cwd,
      id: state.id,
      lock: async (_dir, op) => {
        writeNpmContinuationState(cwd, { ...state, state: terminal })
        return op()
      },
      finalize: async () => {
        finalizeCalls += 1
        return { kind: 'published' }
      },
    })
    assert.equal(finalizeCalls, 0)
  }
})

test('runNpmPublishContinuation blocks and rethrows when journal is missing or mismatched', async t => {
  const cwd = makeTempDir(t)
  const state = makeState()
  writeNpmContinuationState(cwd, state)

  await assert.rejects(
    () => runNpmPublishContinuation({ cwd, id: state.id }),
    /Npm continuation differs from its journal/u,
  )
  const afterMissing = readNpmContinuationState(cwd, state.id)
  assert.equal(afterMissing?.state, 'blocked')
  assert.equal(afterMissing?.code, 'JOURNAL_IDENTITY_CHANGED')

  writeNpmContinuationState(cwd, state)
  writeNpmPublishJournal(cwd, makeJournal({ targetVersion: '9.9.9' }))
  await assert.rejects(
    () => runNpmPublishContinuation({ cwd, id: state.id }),
    /Npm continuation differs from its journal/u,
  )
  const afterMismatch = readNpmContinuationState(cwd, state.id)
  assert.equal(afterMismatch?.state, 'blocked')
  assert.equal(afterMismatch?.code, 'JOURNAL_IDENTITY_CHANGED')
})

test('runNpmPublishContinuation marks published when journal is already published', async t => {
  const cwd = makeTempDir(t)
  const state = makeState()
  writeNpmContinuationState(cwd, state)
  writeNpmPublishJournal(cwd, makeJournal({ approved: true, published: true }))

  let finalizeCalls = 0
  await runNpmPublishContinuation({
    cwd,
    id: state.id,
    finalize: async () => {
      finalizeCalls += 1
      return { kind: 'published' }
    },
  })

  assert.equal(finalizeCalls, 0)
  const saved = readNpmContinuationState(cwd, state.id)
  assert.equal(saved?.state, 'published')
  assert.equal(saved?.starts, 0)
})

test('runNpmPublishContinuation blocks when retry budget is already exhausted', async t => {
  const cwd = makeTempDir(t)
  const state = makeState({ starts: NPM_CONTINUATION_MAX_STARTS })
  writeNpmContinuationState(cwd, state)
  writeNpmPublishJournal(cwd, makeJournal())

  let finalizeCalls = 0
  await runNpmPublishContinuation({
    cwd,
    id: state.id,
    finalize: async () => {
      finalizeCalls += 1
      return { kind: 'published' }
    },
  })

  assert.equal(finalizeCalls, 0)
  const saved = readNpmContinuationState(cwd, state.id)
  assert.equal(saved?.state, 'blocked')
  assert.equal(saved?.code, 'RETRY_EXHAUSTED')
})

test('runNpmPublishContinuation publishes after verifying identity and invoking finalize', async t => {
  const cwd = makeTempDir(t)
  const state = makeState({ starts: 1, code: 'HTTP_503' })
  writeNpmContinuationState(cwd, state)
  writeNpmPublishJournal(cwd, makeJournal({ approved: false }))

  let ensureIdentityResult: boolean | undefined
  let runningSnapshot: NpmContinuationState | undefined
  await runNpmPublishContinuation({
    cwd,
    id: state.id,
    identity: okIdentity('alice'),
    finalize: async config => {
      runningSnapshot = readNpmContinuationState(cwd, state.id)
      assert.equal(config.cwd, cwd)
      assert.equal(config.repository, REPO)
      assert.equal(config.packageName, '@vowen/pkg')
      assert.equal(config.runId, 101)
      assert.equal(config.expectedRunAttempt, 1)
      ensureIdentityResult = await config.deps?.ensureIdentity?.('@vowen/pkg')
      return { kind: 'published' }
    },
  })

  assert.equal(runningSnapshot?.state, 'running')
  assert.equal(runningSnapshot?.starts, 2)
  assert.equal(ensureIdentityResult, true)

  const saved = readNpmContinuationState(cwd, state.id)
  assert.equal(saved?.state, 'published')
  assert.equal(saved?.starts, 2)
  assert.equal(saved?.code, undefined)
})

test('runNpmPublishContinuation skips pre-check identity when journal is approved', async t => {
  const cwd = makeTempDir(t)
  const state = makeState()
  writeNpmContinuationState(cwd, state)
  writeNpmPublishJournal(cwd, makeJournal({ approved: true }))

  let finalizeCalls = 0
  await runNpmPublishContinuation({
    cwd,
    id: state.id,
    finalize: async () => {
      finalizeCalls += 1
      return { kind: 'published' }
    },
  })

  assert.equal(finalizeCalls, 1)
  assert.equal(readNpmContinuationState(cwd, state.id)?.state, 'published')
})

test('runNpmPublishContinuation handles non-published finalize result and journal mutation during finalize', async t => {
  const cwd = makeTempDir(t)
  const state = makeState()
  writeNpmContinuationState(cwd, state)
  writeNpmPublishJournal(cwd, makeJournal({ approved: true }))

  const failMock = t.mock.method(logger, 'fail', () => logger)
  await runNpmPublishContinuation({
    cwd,
    id: state.id,
    finalize: async () =>
      ({ kind: 'reserved' }) as unknown as { kind: 'published' },
  })

  assert.equal(failMock.mock.callCount(), 1)
  assert.match(
    String(failMock.mock.calls[0]?.arguments[0]),
    /Npm continuation stopped \(UNKNOWN\)/u,
  )
  let saved = readNpmContinuationState(cwd, state.id)
  assert.equal(saved?.state, 'blocked')
  assert.equal(saved?.code, 'UNKNOWN')

  writeNpmContinuationState(cwd, state)
  await runNpmPublishContinuation({
    cwd,
    id: state.id,
    finalize: async () => {
      writeNpmPublishJournal(cwd, makeJournal({ targetVersion: '3.0.0' }))
      return { kind: 'published' }
    },
  })
  assert.equal(failMock.mock.callCount(), 2)
  saved = readNpmContinuationState(cwd, state.id)
  assert.equal(saved?.state, 'blocked')
  assert.equal(saved?.code, 'UNKNOWN')
})

test('runNpmPublishContinuation handles NPM_AUTH_REQUIRED with notify, logger.log fallback, and already-notified state', async t => {
  const cwd = makeTempDir(t)
  const state = makeState({ starts: 2, notified: false })
  writeNpmContinuationState(cwd, state)
  writeNpmPublishJournal(cwd, makeJournal({ approved: false }))

  const notifications: string[] = []
  let finalizeCalls = 0
  await runNpmPublishContinuation({
    cwd,
    id: state.id,
    identity: async () => ({
      ok: false,
      currentUser: 'wrong-user',
      read: { kind: 'known', names: ['alice'] },
    }),
    notify: message => notifications.push(message),
    finalize: async () => {
      finalizeCalls += 1
      return { kind: 'published' }
    },
  })

  assert.equal(finalizeCalls, 0)
  assert.equal(notifications.length, 1)
  assert.match(
    notifications[0]!,
    /npm authentication is required for @vowen\/pkg@1\.2\.3/u,
  )
  let saved = readNpmContinuationState(cwd, state.id)
  assert.equal(saved?.state, 'authentication-required')
  assert.equal(saved?.starts, 2)
  assert.equal(saved?.code, 'NPM_AUTH_REQUIRED')
  assert.equal(saved?.notified, true)

  writeNpmContinuationState(cwd, state)
  const logMock = t.mock.method(logger, 'log', () => logger)
  await runNpmPublishContinuation({
    cwd,
    id: state.id,
    identity: async () => ({
      ok: false,
      currentUser: undefined,
      read: { kind: 'known', names: ['alice'] },
    }),
  })
  assert.equal(logMock.mock.callCount(), 1)
  assert.match(
    String(logMock.mock.calls[0]?.arguments[0]),
    /npm authentication is required for @vowen\/pkg@1\.2\.3/u,
  )

  writeNpmContinuationState(cwd, { ...state, notified: true })
  await runNpmPublishContinuation({
    cwd,
    id: state.id,
    identity: async () => ({
      ok: false,
      currentUser: undefined,
      read: { kind: 'known', names: ['alice'] },
    }),
    notify: message => notifications.push(message),
  })
  assert.equal(notifications.length, 1)
  assert.equal(logMock.mock.callCount(), 1)
  saved = readNpmContinuationState(cwd, state.id)
  assert.equal(saved?.state, 'authentication-required')
  assert.equal(saved?.starts, 2)
})

test('runNpmPublishContinuation retries retryable errors under budget and blocks on exhaustion or non-retryable errors', async t => {
  const cwd = makeTempDir(t)
  const state = makeState({ starts: 0 })
  writeNpmContinuationState(cwd, state)
  writeNpmPublishJournal(cwd, makeJournal({ approved: false }))

  await assert.rejects(
    () =>
      runNpmPublishContinuation({
        cwd,
        id: state.id,
        identity: async () => ({
          ok: false,
          currentUser: 'alice',
          read: { kind: 'unreachable', detail: 'ECONNRESET' },
        }),
      }),
    error => {
      assert.ok(error instanceof NpmPublishRetryError)
      assert.equal(error.code, 'NPM_REGISTRY_UNAVAILABLE')
      assert.equal(error.retryable, true)
      return true
    },
  )

  let saved = readNpmContinuationState(cwd, state.id)
  assert.equal(saved?.state, 'pending')
  assert.equal(saved?.starts, 1)
  assert.equal(saved?.code, 'NPM_REGISTRY_UNAVAILABLE')

  const failMock = t.mock.method(logger, 'fail', () => logger)
  writeNpmContinuationState(cwd, {
    ...state,
    starts: NPM_CONTINUATION_MAX_STARTS - 1,
  })
  await runNpmPublishContinuation({
    cwd,
    id: state.id,
    identity: okIdentity('alice'),
    finalize: async () => {
      throw new NpmPublishRetryError('HTTP_503', { retryable: true })
    },
  })
  assert.equal(failMock.mock.callCount(), 1)
  saved = readNpmContinuationState(cwd, state.id)
  assert.equal(saved?.state, 'blocked')
  assert.equal(saved?.starts, NPM_CONTINUATION_MAX_STARTS)
  assert.equal(saved?.code, 'HTTP_503')

  writeNpmContinuationState(cwd, { ...state, starts: 0 })
  writeNpmPublishJournal(
    cwd,
    makeJournal({
      approved: false,
      retries: {
        finalize: {
          attempts: 6,
          nextRetryAt: 0,
          lastCode: 'HTTP_503',
          state: 'exhausted',
        },
      },
    }),
  )
  await runNpmPublishContinuation({
    cwd,
    id: state.id,
    identity: okIdentity('alice'),
  })
  assert.equal(failMock.mock.callCount(), 2)
  assert.match(String(failMock.mock.calls[1]?.arguments[0]), /RETRY_EXHAUSTED/u)
  saved = readNpmContinuationState(cwd, state.id)
  assert.equal(saved?.state, 'blocked')
  assert.equal(saved?.code, 'RETRY_EXHAUSTED')
})
