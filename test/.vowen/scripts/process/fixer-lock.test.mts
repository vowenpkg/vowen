import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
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

const MOCK_KEY = Symbol.for('vowen.test.fixerLockMocks')

interface FixerLockMockState {
  strictDeleteSync?:
    | ((target: string, options?: { base?: string; where?: string }) => void)
    | undefined
  withMirrorLockLiftedSync?:
    | (<T>(filePath: string, fn: () => T) => T)
    | undefined
}

const mockState: FixerLockMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const strictUrl = new URL(
  '../../../../.vowen/scripts/fs/strict.mts',
  import.meta.url,
).href
const mirrorLockUrl = new URL(
  '../../../../.vowen/scripts/fs/mirror-lock.mts',
  import.meta.url,
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/process/fixer-lock.mts')) {
      if (specifier === '../fs/strict.mts') {
        return { shortCircuit: true, url: 'virtual:fixer-lock-strict' }
      }
      if (specifier === '../fs/mirror-lock.mts') {
        return { shortCircuit: true, url: 'virtual:fixer-lock-mirror-lock' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'virtual:fixer-lock-strict') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          import { strictDeleteSync as realStrictDeleteSync } from ${JSON.stringify(strictUrl)}
          export function strictDeleteSync(target, options) {
            const state = globalThis[Symbol.for('vowen.test.fixerLockMocks')]
            const fn = state?.strictDeleteSync ?? realStrictDeleteSync
            return fn(target, options)
          }
        `,
      }
    }
    if (url === 'virtual:fixer-lock-mirror-lock') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          import { withMirrorLockLiftedSync as realWithMirrorLockLiftedSync } from ${JSON.stringify(mirrorLockUrl)}
          export function withMirrorLockLiftedSync(filePath, fn) {
            const state = globalThis[Symbol.for('vowen.test.fixerLockMocks')]
            const wrapper = state?.withMirrorLockLiftedSync ?? realWithMirrorLockLiftedSync
            return wrapper(filePath, fn)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  FIXER_LOCK_ENV,
  acquireFixerLock,
  describeHolder,
  fixerLockPath,
  isPidAlive,
  parseLockInfo,
} = await import('../../../../.vowen/scripts/process/fixer-lock.mts')

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fixer-lock-'))
  t.after(() => {
    chmodSync(dir, 0o755)
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test.after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

test('fixerLockPath returns path under .cache/vowen', () => {
  assert.equal(
    fixerLockPath('/repo/root'),
    path.join('/repo/root', '.cache', 'vowen', 'fixer.lock.json'),
  )
})

test('isPidAlive checks validity, live process, EPERM, and ESRCH', t => {
  assert.equal(isPidAlive(0), false)
  assert.equal(isPidAlive(-5), false)
  assert.equal(isPidAlive(1.5), false)
  assert.equal(isPidAlive(Number.NaN), false)
  assert.equal(isPidAlive(process.pid), true)

  t.mock.method(process, 'kill', (pid: number) => {
    if (pid === 4242) {
      const err = new Error('EPERM') as NodeJS.ErrnoException
      err.code = 'EPERM'
      throw err
    }
    if (pid === 4243) {
      const err = new Error('ESRCH') as NodeJS.ErrnoException
      err.code = 'ESRCH'
      throw err
    }
    if (pid === 4244) {
      throw 'non-object'
    }
    return true
  })

  assert.equal(isPidAlive(4242), true)
  assert.equal(isPidAlive(4243), false)
  assert.equal(isPidAlive(4244), false)
})

test('parseLockInfo validates JSON and required field types', () => {
  assert.equal(parseLockInfo('not-json'), undefined)
  assert.equal(parseLockInfo('null'), undefined)
  assert.equal(parseLockInfo('123'), undefined)
  assert.equal(parseLockInfo('"str"'), undefined)
  assert.equal(
    parseLockInfo(JSON.stringify({ pid: '1', script: 'fix', since: 'now' })),
    undefined,
  )
  assert.equal(
    parseLockInfo(JSON.stringify({ pid: 1, script: 2, since: 'now' })),
    undefined,
  )
  assert.equal(
    parseLockInfo(JSON.stringify({ pid: 1, script: 'fix', since: 3 })),
    undefined,
  )
  assert.deepEqual(
    parseLockInfo(
      JSON.stringify({
        pid: 123,
        script: 'fix.mts',
        since: '2026-01-01T00:00:00.000Z',
        extra: 'ignored',
      }),
    ),
    {
      pid: 123,
      script: 'fix.mts',
      since: '2026-01-01T00:00:00.000Z',
    },
  )
})

test('describeHolder formats contention message', () => {
  const msg = describeHolder({
    pid: 999,
    script: 'lint.mts --fix',
    since: '2026-01-01T00:00:00.000Z',
  })
  assert.match(msg, /pid 999/)
  assert.match(msg, /lint\.mts --fix/)
  assert.match(msg, /2026-01-01T00:00:00\.000Z/)
})

test('acquireFixerLock acquires, writes info, sets env, and releases', t => {
  const dir = makeTempDir(t)
  const lockFile = fixerLockPath(dir)
  const env: NodeJS.ProcessEnv = {}

  const result = acquireFixerLock(lockFile, 'fix.mts', { env, pid: 7001 })
  assert.equal(result.acquired, true)
  assert.equal(env[FIXER_LOCK_ENV], '7001')
  assert.equal(existsSync(lockFile), true)

  const parsed = parseLockInfo(readFileSync(lockFile, 'utf8'))
  assert.equal(parsed?.pid, 7001)
  assert.equal(parsed?.script, 'fix.mts')
  assert.ok(parsed?.since)

  result.release()
  assert.equal(env[FIXER_LOCK_ENV], undefined)
  assert.equal(existsSync(lockFile), false)
})

test('acquireFixerLock uses default process.env and process.pid when deps omitted', t => {
  const dir = makeTempDir(t)
  const lockFile = fixerLockPath(dir)
  const prevEnv = process.env[FIXER_LOCK_ENV]
  delete process.env[FIXER_LOCK_ENV]
  t.after(() => {
    if (prevEnv === undefined) {
      delete process.env[FIXER_LOCK_ENV]
    } else {
      process.env[FIXER_LOCK_ENV] = prevEnv
    }
  })

  const result = acquireFixerLock(lockFile, 'default-deps.mts')
  assert.equal(result.acquired, true)
  assert.equal(process.env[FIXER_LOCK_ENV], String(process.pid))
  result.release()
  assert.equal(process.env[FIXER_LOCK_ENV], undefined)
  assert.equal(existsSync(lockFile), false)
})

test('acquireFixerLock short-circuits on reentrancy env var', t => {
  const dir = makeTempDir(t)
  const lockFile = fixerLockPath(dir)
  const env: NodeJS.ProcessEnv = { [FIXER_LOCK_ENV]: '1234' }

  const result = acquireFixerLock(lockFile, 'lint.mts', { env, pid: 5678 })
  assert.equal(result.acquired, true)
  assert.equal(existsSync(lockFile), false)
  result.release()
  assert.equal(env[FIXER_LOCK_ENV], '1234')
})

test('acquireFixerLock returns live holder when contended by another live pid', t => {
  const dir = makeTempDir(t)
  const lockFile = fixerLockPath(dir)
  mkdirSync(path.dirname(lockFile), { recursive: true })
  const holder = {
    pid: 8001,
    script: 'fix.mts',
    since: '2026-01-01T00:00:00.000Z',
  }
  writeFileSync(lockFile, JSON.stringify(holder))

  const env: NodeJS.ProcessEnv = {}
  const result = acquireFixerLock(lockFile, 'lint.mts', {
    env,
    pid: 8002,
    alive: pid => pid === 8001,
  })
  assert.equal(result.acquired, false)
  if (!result.acquired) {
    assert.deepEqual(result.holder, holder)
  }
  assert.equal(env[FIXER_LOCK_ENV], undefined)
})

test('acquireFixerLock steals stale lock from dead pid, same pid, or unparseable file', t => {
  const dir = makeTempDir(t)
  const lockFile = fixerLockPath(dir)
  mkdirSync(path.dirname(lockFile), { recursive: true })

  // Dead pid
  writeFileSync(
    lockFile,
    JSON.stringify({ pid: 9001, script: 'old.mts', since: 'old' }),
  )
  const env1: NodeJS.ProcessEnv = {}
  const res1 = acquireFixerLock(lockFile, 'new.mts', {
    env: env1,
    pid: 9002,
    alive: () => false,
  })
  assert.equal(res1.acquired, true)
  res1.release()

  // Same pid (crashed prior run with same pid)
  writeFileSync(
    lockFile,
    JSON.stringify({ pid: 9002, script: 'prior.mts', since: 'old' }),
  )
  const env2: NodeJS.ProcessEnv = {}
  const res2 = acquireFixerLock(lockFile, 'new.mts', {
    env: env2,
    pid: 9002,
    alive: () => true,
  })
  assert.equal(res2.acquired, true)
  res2.release()

  // Unparseable lock file
  writeFileSync(lockFile, '{corrupt')
  const env3: NodeJS.ProcessEnv = {}
  const res3 = acquireFixerLock(lockFile, 'new.mts', {
    env: env3,
    pid: 9003,
    alive: () => true,
  })
  assert.equal(res3.acquired, true)
  res3.release()
})

test('acquireFixerLock rethrows non-EEXIST errors on write', t => {
  const dir = makeTempDir(t)
  const lockFile = fixerLockPath(dir)
  const lockDir = path.dirname(lockFile)
  mkdirSync(lockDir, { recursive: true })

  mockState.withMirrorLockLiftedSync = () => {
    const err = new Error('EACCES') as NodeJS.ErrnoException
    err.code = 'EACCES'
    throw err
  }
  t.after(() => {
    mockState.withMirrorLockLiftedSync = undefined
  })

  assert.throws(
    () =>
      acquireFixerLock(lockFile, 'fix.mts', {
        env: {},
        pid: 1001,
      }),
    { code: 'EACCES' },
  )
})

test('acquireFixerLock handles EEXIST race when lock file disappears before read', t => {
  const dir = makeTempDir(t)
  const lockFile = fixerLockPath(dir)
  mkdirSync(path.dirname(lockFile), { recursive: true })

  let calls = 0
  mockState.withMirrorLockLiftedSync = (_filePath, fn) => {
    calls += 1
    if (calls === 1) {
      const err = new Error('EEXIST') as NodeJS.ErrnoException
      err.code = 'EEXIST'
      throw err
    }
    return fn()
  }
  t.after(() => {
    mockState.withMirrorLockLiftedSync = undefined
  })

  const env: NodeJS.ProcessEnv = {}
  const result = acquireFixerLock(lockFile, 'race.mts', {
    env,
    pid: 2001,
  })
  assert.equal(result.acquired, true)
  assert.equal(calls, 2)
  result.release()
})

test('acquireFixerLock reports synthetic holder when stale lock keeps reappearing', t => {
  const dir = makeTempDir(t)
  const lockFile = fixerLockPath(dir)
  mkdirSync(path.dirname(lockFile), { recursive: true })
  writeFileSync(
    lockFile,
    JSON.stringify({ pid: 3001, script: 'stale.mts', since: 'old' }),
  )

  mockState.strictDeleteSync = () => {
    // Simulate another writer immediately recreating the stale file.
  }
  t.after(() => {
    mockState.strictDeleteSync = undefined
  })

  const env: NodeJS.ProcessEnv = {}
  const result = acquireFixerLock(lockFile, 'fix.mts', {
    env,
    pid: 3002,
    alive: () => false,
  })
  assert.equal(result.acquired, false)
  if (!result.acquired) {
    assert.deepEqual(result.holder, {
      pid: -1,
      script: 'unknown (lock file kept reappearing)',
      since: 'unknown',
    })
  }
})
