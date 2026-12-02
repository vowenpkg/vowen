import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  type CredentialKeychainAttentionRecord,
  type CredentialKeychainAttentionStorage,
  runCredentialKeychainAccess,
} from '../../../../.vowen/scripts/auth/keychain-access.mts'
import {
  clearPath,
  setPath,
} from '../../../../.vowen/scripts/paths/runtime.mts'

const BINDING_ID = 'a'.repeat(64)
const OTHER_BINDING_ID = 'b'.repeat(64)
const ATTEMPT_ID = 'c'.repeat(32)

function makeMemoryStorage(initial: unknown = undefined): {
  storage: CredentialKeychainAttentionStorage
  writes: Array<CredentialKeychainAttentionRecord | null>
  clearedAttempts: string[]
  setValue: (value: unknown) => void
} {
  let current: unknown = initial
  const writes: Array<CredentialKeychainAttentionRecord | null> = []
  const clearedAttempts: string[] = []
  return {
    storage: {
      async read() {
        return current
      },
      async write(value) {
        current = value
        writes.push(value)
      },
      async clearIfCurrent(attemptId) {
        clearedAttempts.push(attemptId)
        if (
          typeof current === 'object' &&
          current !== null &&
          (current as { attemptId?: unknown }).attemptId === attemptId
        ) {
          current = undefined
          return true
        }
        return false
      },
    },
    writes,
    clearedAttempts,
    setValue(value) {
      current = value
    },
  }
}

test('rejects invalid bindingId and invalid clock values', async () => {
  const { storage } = makeMemoryStorage()

  await assert.rejects(
    runCredentialKeychainAccess({
      bindingId: 'not-a-hex-binding-id',
      mode: 'background',
      storage,
      async operation() {
        return { outcome: 'missing' }
      },
    }),
    /Credential Keychain binding ID is invalid\./,
  )

  for (const badTime of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(
      runCredentialKeychainAccess({
        bindingId: BINDING_ID,
        mode: 'attended-retry',
        storage,
        clock: () => badTime,
        async operation() {
          return { outcome: 'missing' }
        },
      }),
      /Credential Keychain attention time is invalid\./,
    )
  }
})

test('background mode returns persisted attention record without running operation', async () => {
  for (const reason of [
    'cancelled',
    'timed-out',
    'uncertain-failure',
  ] as const) {
    const record: CredentialKeychainAttentionRecord = {
      schemaVersion: 1,
      attemptId: ATTEMPT_ID,
      bindingId: OTHER_BINDING_ID,
      reason,
      recordedAt: 1234,
    }
    const { storage } = makeMemoryStorage(record)
    let called = false

    const result = await runCredentialKeychainAccess({
      bindingId: BINDING_ID,
      mode: 'background',
      storage,
      async operation() {
        called = true
        return { outcome: 'ready', value: 'token' }
      },
    })

    assert.equal(called, false)
    assert.deepEqual(result, {
      outcome: 'attention-required',
      bindingId: OTHER_BINDING_ID,
      reason,
      recordedAt: 1234,
    })
  }
})

test('background mode rejects malformed persisted attention records', async () => {
  const valid: CredentialKeychainAttentionRecord = {
    schemaVersion: 1,
    attemptId: ATTEMPT_ID,
    bindingId: BINDING_ID,
    reason: 'cancelled',
    recordedAt: 100,
  }
  const invalidPayloads: unknown[] = [
    'not-an-object',
    [],
    { ...valid, extra: 1 },
    { ...valid, schemaVersion: 2 },
    { ...valid, attemptId: 'short' },
    { ...valid, bindingId: 'short' },
    { ...valid, reason: 'other' },
    { ...valid, recordedAt: -1 },
    { ...valid, recordedAt: 1.2 },
    { ...valid, recordedAt: '100' },
  ]

  for (const payload of invalidPayloads) {
    const { storage } = makeMemoryStorage(payload)
    await assert.rejects(
      runCredentialKeychainAccess({
        bindingId: BINDING_ID,
        mode: 'background',
        storage,
        async operation() {
          return { outcome: 'missing' }
        },
      }),
      /Credential Keychain attention state is invalid\./,
    )
  }
})

test('background mode runs operation when storage is empty or null and handles all outcomes', async () => {
  // oxlint-disable-next-line vowen/prefer-undefined-over-null -- JSON metadata clears with null.
  for (const initial of [undefined, null]) {
    const { storage, clearedAttempts } = makeMemoryStorage(initial)
    const ready = await runCredentialKeychainAccess({
      bindingId: BINDING_ID,
      mode: 'background',
      storage,
      async operation(mode) {
        assert.equal(mode, 'background')
        return { outcome: 'ready', value: 42 }
      },
    })
    assert.deepEqual(ready, { outcome: 'ready', value: 42 })
    assert.equal(clearedAttempts.length, 0)
  }

  const missingMem = makeMemoryStorage()
  const missing = await runCredentialKeychainAccess({
    bindingId: BINDING_ID,
    mode: 'background',
    storage: missingMem.storage,
    async operation() {
      return { outcome: 'missing' }
    },
  })
  assert.deepEqual(missing, { outcome: 'missing' })

  const attentionMem = makeMemoryStorage()
  const attention = await runCredentialKeychainAccess({
    bindingId: BINDING_ID,
    mode: 'background',
    storage: attentionMem.storage,
    clock: () => 5000,
    async operation() {
      return { outcome: 'attention-required', reason: 'timed-out' }
    },
  })
  assert.deepEqual(attention, {
    outcome: 'attention-required',
    bindingId: BINDING_ID,
    reason: 'timed-out',
    recordedAt: 5000,
  })
  assert.equal(attentionMem.writes.length, 1)
  assert.equal(attentionMem.writes[0]?.reason, 'timed-out')
})

test('attended-retry records attempt, clears on ready, skips clear on missing, and persists error/attention', async () => {
  const readyMem = makeMemoryStorage()
  let tick = 100
  const ready = await runCredentialKeychainAccess({
    bindingId: BINDING_ID,
    mode: 'attended-retry',
    storage: readyMem.storage,
    clock: () => ++tick,
    async operation(mode) {
      assert.equal(mode, 'attended-retry')
      assert.equal(readyMem.writes.length, 1)
      assert.equal(readyMem.writes[0]?.reason, 'uncertain-failure')
      return { outcome: 'ready', value: 'ok' }
    },
  })
  assert.deepEqual(ready, { outcome: 'ready', value: 'ok' })
  assert.deepEqual(readyMem.clearedAttempts, [readyMem.writes[0]?.attemptId])

  const missingMem = makeMemoryStorage()
  const missing = await runCredentialKeychainAccess({
    bindingId: BINDING_ID,
    mode: 'attended-retry',
    storage: missingMem.storage,
    clock: () => 200,
    async operation() {
      return { outcome: 'missing' }
    },
  })
  assert.deepEqual(missing, { outcome: 'missing' })
  assert.equal(missingMem.clearedAttempts.length, 0)

  const throwMem = makeMemoryStorage()
  await assert.rejects(
    runCredentialKeychainAccess({
      bindingId: BINDING_ID,
      mode: 'attended-retry',
      storage: throwMem.storage,
      clock: () => 300,
      async operation() {
        throw new Error('operation failed')
      },
    }),
    /operation failed/,
  )
  assert.equal(throwMem.writes.length, 2)
  assert.equal(throwMem.writes[1]?.reason, 'uncertain-failure')
})

test('defaultCredentialKeychainAttentionStorage persists and clears attention state in isolated dir', async t => {
  const stateDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-keychain-access-'))
  t.after(() => {
    clearPath('socket-state-dir')
    rmSync(stateDir, { recursive: true, force: true })
  })
  setPath('socket-state-dir', stateDir)
  const attentionFile = path.join(
    stateDir,
    'credentials',
    'keychain-attention.json',
  )

  const attendedAttention = await runCredentialKeychainAccess({
    bindingId: BINDING_ID,
    mode: 'attended-retry',
    async operation() {
      return { outcome: 'attention-required', reason: 'cancelled' }
    },
  })
  assert.equal(attendedAttention.outcome, 'attention-required')
  assert.equal(attendedAttention.reason, 'cancelled')

  const backgroundBlocked = await runCredentialKeychainAccess({
    bindingId: BINDING_ID,
    mode: 'background',
    async operation() {
      throw new Error('should not run')
    },
  })
  assert.equal(backgroundBlocked.outcome, 'attention-required')
  assert.equal(backgroundBlocked.reason, 'cancelled')

  const readyCleared = await runCredentialKeychainAccess({
    bindingId: BINDING_ID,
    mode: 'attended-retry',
    async operation() {
      return { outcome: 'ready', value: 'fresh' }
    },
  })
  assert.deepEqual(readyCleared, { outcome: 'ready', value: 'fresh' })
  assert.equal(readFileSync(attentionFile, 'utf8').trim(), 'null')

  // When another attempt overwrites the file during operation, clearIfCurrent returns false and keeps the newer record.
  const overwritten = await runCredentialKeychainAccess({
    bindingId: BINDING_ID,
    mode: 'attended-retry',
    async operation() {
      const replacement: CredentialKeychainAttentionRecord = {
        schemaVersion: 1,
        attemptId: ATTEMPT_ID,
        bindingId: OTHER_BINDING_ID,
        reason: 'timed-out',
        recordedAt: 999,
      }
      writeFileSync(attentionFile, `${JSON.stringify(replacement)}\n`, {
        mode: 0o600,
      })
      return { outcome: 'ready', value: 'stale-winner' }
    },
  })
  assert.deepEqual(overwritten, { outcome: 'ready', value: 'stale-winner' })
  const persisted = JSON.parse(
    readFileSync(attentionFile, 'utf8'),
  ) as CredentialKeychainAttentionRecord
  assert.equal(persisted.attemptId, ATTEMPT_ID)
  assert.equal(persisted.reason, 'timed-out')
})
