import assert from 'node:assert/strict'
import {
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
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const MUTEX_URL = pathToFileURL(
  fileURLToPath(
    new URL('../../../../.vowen/scripts/git/mutex.mts', import.meta.url),
  ),
).href
const MOCK_KEY = Symbol.for('vowen.test.git.mutex.mocks')

interface MutexMockState {
  gitResult: { status: number | null; stdout: string | undefined }
  sleepCalls: number[]
  onSleep: ((ms: number) => void) | undefined
}

const mockState: MutexMockState = {
  gitResult: { status: 1, stdout: '' },
  sleepCalls: [],
  onSleep: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const EXEC_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
const state = globalThis[Symbol.for('vowen.test.git.mutex.mocks')]
export function gitSync() {
  return state.gitResult
}
`)}`

const TIMERS_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
const state = globalThis[Symbol.for('vowen.test.git.mutex.mocks')]
export function sleep(ms) {
  state.sleepCalls.push(ms)
  if (state.onSleep) {
    state.onSleep(ms)
  }
  return Promise.resolve()
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === MUTEX_URL) {
      if (specifier === './exec.mts') {
        return { shortCircuit: true, url: EXEC_MOCK_URL }
      }
      if (specifier === '../promises/timers.mts') {
        return { shortCircuit: true, url: TIMERS_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

const {
  acquireGitMutex,
  GIT_MUTEX_STALE_MS,
  GIT_MUTEX_TIMEOUT_MS,
  isGitIndexContention,
  resolveRepoRoot,
  retryGit,
} = await import('../../../../.vowen/scripts/git/mutex.mts')

test('constants and resolveRepoRoot handle toplevel output and fallback', () => {
  assert.equal(GIT_MUTEX_STALE_MS, 180_000)
  assert.equal(GIT_MUTEX_TIMEOUT_MS, 90_000)

  mockState.gitResult = { status: 0, stdout: '  /repo/root\n' }
  assert.equal(resolveRepoRoot('/repo/root/sub'), '/repo/root')

  mockState.gitResult = { status: 0, stdout: undefined }
  assert.equal(resolveRepoRoot('/fallback/dir'), '/fallback/dir')

  mockState.gitResult = { status: 128, stdout: '/ignored' }
  assert.equal(resolveRepoRoot('/not-git'), '/not-git')
})

test('isGitIndexContention recognizes lock messages and rejects unrelated errors', () => {
  assert.equal(
    isGitIndexContention("fatal: Unable to create '/repo/.git/index.lock'"),
    true,
  )
  assert.equal(
    isGitIndexContention('Another git process seems to be running'),
    true,
  )
  assert.equal(
    isGitIndexContention('Unable to create /repo/.git/refs/heads/main.lock'),
    true,
  )
  assert.equal(isGitIndexContention('fatal: bad object HEAD'), false)
})

test('acquireGitMutex acquires lock, writes meta.json, and release deletes lockDir', async t => {
  const repoDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-git-mutex-'))
  t.after(() => rmSync(repoDir, { recursive: true, force: true }))
  mockState.gitResult = { status: 0, stdout: `${repoDir}\n` }

  const release = await acquireGitMutex(repoDir)
  assert.ok(release)

  const lockDir = path.join(
    repoDir,
    '.cache',
    'vowen',
    'git-mutex',
    'land.lock',
  )
  const meta = JSON.parse(
    readFileSync(path.join(lockDir, 'meta.json'), 'utf8'),
  ) as { pid: number; ts: number }
  assert.equal(meta.pid, process.pid)
  assert.equal(typeof meta.ts, 'number')

  await release()
  assert.equal(existsSync(lockDir), false)
})

test('acquireGitMutex steals stale locks from dead pid, expired ts, missing ts, or corrupt meta', async t => {
  const repoDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-git-mutex-stale-'))
  t.after(() => rmSync(repoDir, { recursive: true, force: true }))
  mockState.gitResult = { status: 1, stdout: '' }

  const lockDir = path.join(
    repoDir,
    '.cache',
    'vowen',
    'git-mutex',
    'land.lock',
  )
  const metaPath = path.join(lockDir, 'meta.json')

  // 1. Dead pid (mock process.kill to throw ESRCH)
  mkdirSync(lockDir, { recursive: true })
  writeFileSync(metaPath, JSON.stringify({ pid: 999_999, ts: Date.now() }))
  t.mock.method(process, 'kill', (pid: number) => {
    if (pid === 999_999) {
      throw new Error('ESRCH')
    }
    return true
  })
  const r1 = await acquireGitMutex(repoDir)
  assert.ok(r1)
  await r1()

  // 2. Expired timestamp with live pid
  mkdirSync(lockDir, { recursive: true })
  writeFileSync(
    metaPath,
    JSON.stringify({ pid: process.pid, ts: Date.now() - 10_000 }),
  )
  const r2 = await acquireGitMutex(repoDir, { staleMs: 100 })
  assert.ok(r2)
  await r2()

  // 3. Missing ts (falls back to 0, so age > staleMs)
  mkdirSync(lockDir, { recursive: true })
  writeFileSync(metaPath, JSON.stringify({ pid: process.pid }))
  const r3 = await acquireGitMutex(repoDir)
  assert.ok(r3)
  await r3()

  // 4. Corrupt/unreadable meta.json
  mkdirSync(lockDir, { recursive: true })
  writeFileSync(metaPath, '{invalid-json')
  const r4 = await acquireGitMutex(repoDir)
  assert.ok(r4)
  await r4()
})

test('acquireGitMutex polls and returns undefined on timeout when held by live process', async t => {
  const repoDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-git-mutex-wait-'))
  t.after(() => rmSync(repoDir, { recursive: true, force: true }))
  mockState.gitResult = { status: 0, stdout: repoDir }
  mockState.sleepCalls.length = 0

  let now = 1_000_000
  t.mock.method(Date, 'now', () => now)
  mockState.onSleep = ms => {
    now += ms
  }
  t.after(() => {
    mockState.onSleep = undefined
  })

  const lockDir = path.join(
    repoDir,
    '.cache',
    'vowen',
    'git-mutex',
    'land.lock',
  )
  mkdirSync(lockDir, { recursive: true })
  // Test without numeric pid as well, while ts stays within staleMs
  writeFileSync(path.join(lockDir, 'meta.json'), JSON.stringify({ ts: now }))

  const res = await acquireGitMutex(repoDir, {
    staleMs: 60_000,
    timeoutMs: 500,
  })
  assert.equal(res, undefined)
  assert.deepEqual(mockState.sleepCalls, [300, 300])
})

test('retryGit returns immediately on success or non-contention failure, and retries contention up to attempts', async () => {
  mockState.sleepCalls.length = 0

  let calls = 0
  const immediate = await retryGit(() => {
    calls += 1
    return { ok: true, out: 'done' }
  })
  assert.deepEqual(immediate, { ok: true, out: 'done' })
  assert.equal(calls, 1)
  assert.deepEqual(mockState.sleepCalls, [])

  calls = 0
  const nonContention = await retryGit(() => {
    calls += 1
    return { ok: false, out: 'fatal: not a git repo' }
  })
  assert.deepEqual(nonContention, { ok: false, out: 'fatal: not a git repo' })
  assert.equal(calls, 1)

  calls = 0
  const recovered = await retryGit(
    () => {
      calls += 1
      if (calls < 3) {
        return { ok: false, out: 'index.lock exists' }
      }
      return { ok: true, out: 'committed' }
    },
    { attempts: 4, baseDelayMs: 50 },
  )
  assert.deepEqual(recovered, { ok: true, out: 'committed' })
  assert.equal(calls, 3)
  assert.deepEqual(mockState.sleepCalls, [50, 100])

  mockState.sleepCalls.length = 0
  calls = 0
  const exhausted = await retryGit(
    () => {
      calls += 1
      return { ok: false, out: 'Another git process is running' }
    },
    { attempts: 2 },
  )
  assert.deepEqual(exhausted, {
    ok: false,
    out: 'Another git process is running',
  })
  assert.equal(calls, 2)
  assert.deepEqual(mockState.sleepCalls, [300])
})
