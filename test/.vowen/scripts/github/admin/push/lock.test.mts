import assert from 'node:assert/strict'
import type { PathLike, linkSync } from 'node:fs'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  clearPath,
  setPath,
} from '../../../../../../.vowen/scripts/paths/runtime.mts'
import { closeVowenState } from '../../../../../../.vowen/scripts/state/db.mts'

interface LockMockState {
  linkSyncOverride?:
    | ((
        existingPath: PathLike,
        newPath: PathLike,
        real: typeof linkSync,
      ) => void)
    | undefined
  safeDeleteSyncOverride?:
    | ((
        target: string,
        options: unknown,
        real: (target: string, options?: unknown) => void,
      ) => void)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.adminPushLockMocks')
const mockState: LockMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const safeFsUrl = pathToFileURL(path.resolve('.vowen/scripts/fs/safe.mts')).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:lock-node-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { linkSync as realLinkSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
          const state = globalThis[Symbol.for('vowen.test.adminPushLockMocks')]
          export { mkdirSync, readFileSync, writeFileSync }
          export function linkSync(existingPath, newPath) {
            if (state.linkSyncOverride) {
              return state.linkSyncOverride(existingPath, newPath, realLinkSync)
            }
            return realLinkSync(existingPath, newPath)
          }
        `,
      }
    }
    if (url === 'mock:lock-safe-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { safeDeleteSync as realSafeDeleteSync } from ${JSON.stringify(safeFsUrl)}
          const state = globalThis[Symbol.for('vowen.test.adminPushLockMocks')]
          export function safeDeleteSync(target, options) {
            if (state.safeDeleteSyncOverride) {
              return state.safeDeleteSyncOverride(target, options, realSafeDeleteSync)
            }
            return realSafeDeleteSync(target, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/github/admin/push/lock.mts')
    ) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: 'mock:lock-node-fs' }
      }
      if (specifier === '../../../fs/safe.mts') {
        return { shortCircuit: true, url: 'mock:lock-safe-fs' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { acquireAdminPushLock } =
  await import('../../../../../../.vowen/scripts/github/admin/push/lock.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.linkSyncOverride = undefined
  mockState.safeDeleteSyncOverride = undefined
}

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-push-lock-'))
  t.after(() => {
    resetMocks()
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function syncMutation<T>(operation: () => T): T {
  return operation()
}

test('acquireAdminPushLock acquires and releases with default SQLite mutation and metadata', t => {
  const dir = createTempDir(t)
  const stateDir = path.join(dir, 'state')
  const lockPath = path.join(dir, 'locks', 'push.lock')

  closeVowenState()
  setPath('socket-state-dir', stateDir)
  t.after(() => {
    closeVowenState()
    clearPath('socket-state-dir')
  })

  const lock = acquireAdminPushLock(lockPath)
  assert.equal(existsSync(lockPath), true)
  const owner = JSON.parse(readFileSync(lockPath, 'utf8')) as {
    host: string
    pid: number
    token: string
  }
  assert.equal(owner.host, os.hostname())
  assert.equal(owner.pid, process.pid)
  assert.equal(typeof owner.token, 'string')
  assert.ok(owner.token.length > 0)

  lock.release()
  assert.equal(existsSync(lockPath), false)
})

test('release throws if lock ownership changed or lock file disappeared', t => {
  const dir = createTempDir(t)
  const lockPath = path.join(dir, 'push.lock')

  const lock = acquireAdminPushLock(lockPath, {
    host: 'host-a',
    pid: 100,
    token: 'tok-1',
    withMutation: syncMutation,
  })
  writeFileSync(
    lockPath,
    JSON.stringify({ host: 'host-a', pid: 200, token: 'tok-2' }),
  )
  assert.throws(
    () => lock.release(),
    /Admin push lock ownership changed.*Saw: owner pid 200 on host-a/,
  )

  rmSync(lockPath)
  assert.throws(
    () => lock.release(),
    /Admin push lock ownership changed.*Saw: owner is unreadable/,
  )
})

test('rejects live local owner including default processIsAlive and EPERM errors', t => {
  const dir = createTempDir(t)
  const lockPath = path.join(dir, 'push.lock')
  writeFileSync(
    lockPath,
    JSON.stringify({
      host: 'host-a',
      pid: process.pid,
      token: 'live-token',
    }),
  )

  assert.throws(
    () =>
      acquireAdminPushLock(lockPath, {
        host: 'host-a',
        pid: 9999,
        token: 'new-token',
        withMutation: syncMutation,
      }),
    new RegExp(
      `Another admin push owns the local lock.*owner pid ${process.pid} on host-a`,
    ),
  )

  t.mock.method(process, 'kill', () => {
    throw Object.assign(new Error('permission denied'), { code: 'EPERM' })
  })
  assert.throws(
    () =>
      acquireAdminPushLock(lockPath, {
        host: 'host-a',
        pid: 9999,
        token: 'new-token',
        withMutation: syncMutation,
      }),
    /Another admin push owns the local lock/,
  )
})

test('rejects remote owner and unreadable or malformed lock files', t => {
  const dir = createTempDir(t)
  const lockPath = path.join(dir, 'push.lock')

  writeFileSync(
    lockPath,
    JSON.stringify({ host: 'other-host', pid: 123, token: 'remote-tok' }),
  )
  assert.throws(
    () =>
      acquireAdminPushLock(lockPath, {
        host: 'local-host',
        isProcessAlive: () => false,
        pid: 456,
        token: 'local-tok',
        withMutation: syncMutation,
      }),
    /Another admin push owns the local lock.*owner pid 123 on other-host/,
  )

  for (const invalidContent of [
    '{not-json',
    'null',
    '[]',
    JSON.stringify({ host: 123, pid: 1, token: 't' }),
    JSON.stringify({ host: 'local-host', pid: '1', token: 't' }),
    JSON.stringify({ host: 'local-host', pid: 1, token: 2 }),
  ]) {
    writeFileSync(lockPath, invalidContent)
    assert.throws(
      () =>
        acquireAdminPushLock(lockPath, {
          host: 'local-host',
          isProcessAlive: () => false,
          pid: 456,
          token: 'local-tok',
          withMutation: syncMutation,
        }),
      /Another admin push owns the local lock.*owner is unreadable/,
    )
  }
})

test('reclaims stale lock when owner process fails with ESRCH', t => {
  const dir = createTempDir(t)
  const lockPath = path.join(dir, 'push.lock')
  writeFileSync(
    lockPath,
    JSON.stringify({ host: 'local-host', pid: 42_424, token: 'stale-tok' }),
  )

  t.mock.method(process, 'kill', () => {
    throw Object.assign(new Error('no such process'), { code: 'ESRCH' })
  })

  const lock = acquireAdminPushLock(lockPath, {
    host: 'local-host',
    pid: 1234,
    token: 'fresh-tok',
    withMutation: syncMutation,
  })
  const owner = JSON.parse(readFileSync(lockPath, 'utf8')) as {
    token: string
  }
  assert.equal(owner.token, 'fresh-tok')
  lock.release()
})

test('does not reclaim lock if owner token changed before removal', t => {
  const dir = createTempDir(t)
  const lockPath = path.join(dir, 'push.lock')
  writeFileSync(
    lockPath,
    JSON.stringify({ host: 'local-host', pid: 100, token: 'stale-tok' }),
  )

  assert.throws(
    () =>
      acquireAdminPushLock(lockPath, {
        host: 'local-host',
        isProcessAlive: () => {
          writeFileSync(
            lockPath,
            JSON.stringify({
              host: 'local-host',
              pid: 101,
              token: 'raced-tok',
            }),
          )
          return false
        },
        pid: 200,
        token: 'new-tok',
        withMutation: syncMutation,
      }),
    /Another admin push owns the local lock.*owner pid 100 on local-host/,
  )
})

test('handles ENOENT from safeDeleteSync during stale lock removal and acquires on retry', t => {
  const dir = createTempDir(t)
  const lockPath = path.join(dir, 'push.lock')
  writeFileSync(
    lockPath,
    JSON.stringify({ host: 'local-host', pid: 100, token: 'stale-tok' }),
  )

  let threw = false
  mockState.safeDeleteSyncOverride = (target, options, real) => {
    if (target === lockPath && !threw) {
      threw = true
      real(target, options)
      throw Object.assign(new Error('gone'), { code: 'ENOENT' })
    }
    return real(target, options)
  }

  const lock = acquireAdminPushLock(lockPath, {
    host: 'local-host',
    isProcessAlive: () => false,
    pid: 200,
    token: 'new-tok',
    withMutation: syncMutation,
  })
  assert.equal(existsSync(lockPath), true)
  lock.release()
})

test('rethrows non-ENOENT error from safeDeleteSync during stale lock removal', t => {
  const dir = createTempDir(t)
  const lockPath = path.join(dir, 'push.lock')
  writeFileSync(
    lockPath,
    JSON.stringify({ host: 'local-host', pid: 100, token: 'stale-tok' }),
  )

  mockState.safeDeleteSyncOverride = (target, options, real) => {
    if (target === lockPath) {
      throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
    }
    return real(target, options)
  }

  assert.throws(
    () =>
      acquireAdminPushLock(lockPath, {
        host: 'local-host',
        isProcessAlive: () => false,
        pid: 200,
        token: 'new-tok',
        withMutation: syncMutation,
      }),
    /permission denied/,
  )
})

test('rethrows non-EEXIST error from linkSync and cleans up temporary file', t => {
  const dir = createTempDir(t)
  const lockPath = path.join(dir, 'push.lock')
  const token = 'err-tok'

  mockState.linkSyncOverride = () => {
    throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
  }

  assert.throws(
    () =>
      acquireAdminPushLock(lockPath, {
        host: 'local-host',
        pid: 200,
        token,
        withMutation: syncMutation,
      }),
    /disk full/,
  )
  assert.equal(existsSync(`${lockPath}.${token}.tmp`), false)
})

test('throws repeated lock contention when lock cannot be acquired after two attempts', t => {
  const dir = createTempDir(t)
  const lockPath = path.join(dir, 'push.lock')
  writeFileSync(
    lockPath,
    JSON.stringify({ host: 'local-host', pid: 100, token: 'stale-tok' }),
  )

  mockState.safeDeleteSyncOverride = (target, options, real) => {
    if (target === lockPath) {
      // Simulate another contender immediately recreating the stale lock.
      return
    }
    return real(target, options)
  }

  assert.throws(
    () =>
      acquireAdminPushLock(lockPath, {
        host: 'local-host',
        isProcessAlive: () => false,
        pid: 200,
        token: 'new-tok',
        withMutation: syncMutation,
      }),
    /Could not acquire the local admin push lock.*repeated lock contention/,
  )
})
