import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const QUIESCENCE_URL = pathToFileURL(
  fileURLToPath(
    new URL('../../../../.vowen/scripts/git/quiescence.mts', import.meta.url),
  ),
).href
const MOCK_KEY = Symbol.for('vowen.test.git.quiescence.mocks')

interface SpawnCall {
  cmd: string
  args: readonly string[]
  options: Record<string, unknown> | undefined
}

interface QuiescenceMockState {
  spawnCalls: SpawnCall[]
  spawnHandler:
    | ((
        cmd: string,
        args: readonly string[],
        options: Record<string, unknown> | undefined,
      ) => { status: number | null; stdout: string | Buffer | undefined })
    | undefined
  sleepCalls: number[]
  onSleep: ((ms: number) => void) | undefined
}

const mockState: QuiescenceMockState = {
  spawnCalls: [],
  spawnHandler: undefined,
  sleepCalls: [],
  onSleep: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const CHILD_PROCESS_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
const state = globalThis[Symbol.for('vowen.test.git.quiescence.mocks')]
export function spawnSync(cmd, args, options) {
  state.spawnCalls.push({ cmd, args, options })
  if (state.spawnHandler) {
    return state.spawnHandler(cmd, args, options)
  }
  return { status: 0, stdout: '' }
}
`)}`

const TIMERS_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
const state = globalThis[Symbol.for('vowen.test.git.quiescence.mocks')]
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
    if (context.parentURL === QUIESCENCE_URL) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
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
  awaitQuiescence,
  defaultRun,
  isRepoQuiescent,
  QUIESCENCE_POLL_MS,
  QUIESCENCE_TIMEOUT_MS,
  readQuiescenceSignal,
  signalsStable,
} = await import('../../../../.vowen/scripts/git/quiescence.mts')

test('constants and defaultRun normalize status and stdout types', t => {
  assert.equal(QUIESCENCE_POLL_MS, 300)
  assert.equal(QUIESCENCE_TIMEOUT_MS, 90_000)

  t.after(() => {
    mockState.spawnHandler = undefined
  })

  mockState.spawnCalls.length = 0
  mockState.spawnHandler = () => ({ status: 0, stdout: 'abc\n' })
  assert.deepEqual(defaultRun('git', ['status'], '/tmp/repo'), {
    __proto__: null,
    status: 0,
    stdout: 'abc\n',
  })
  assert.deepEqual(mockState.spawnCalls[0], {
    cmd: 'git',
    args: ['status'],
    options: { cwd: '/tmp/repo', stdioString: true, timeout: 15_000 },
  })

  mockState.spawnHandler = () => ({
    status: null,
    stdout: Buffer.from('buf-out'),
  })
  assert.deepEqual(defaultRun('git', ['status'], '/tmp/repo'), {
    __proto__: null,
    status: undefined,
    stdout: 'buf-out',
  })

  mockState.spawnHandler = () => ({ status: null, stdout: undefined })
  assert.deepEqual(defaultRun('git', ['status'], '/tmp/repo'), {
    __proto__: null,
    status: undefined,
    stdout: '',
  })
})

test('readQuiescenceSignal parses HEAD, origin/main, tracked-only dirty count, and relative/absolute git-dir index.lock', t => {
  const repoDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-quiescence-'))
  t.after(() => rmSync(repoDir, { recursive: true, force: true }))

  const gitDir = path.join(repoDir, '.git')
  mkdirSync(gitDir, { recursive: true })
  writeFileSync(path.join(gitDir, 'index.lock'), '')

  const sigWithRelativeGitDir = readQuiescenceSignal(repoDir, (_cmd, args) => {
    const sub = args[2]
    if (sub === 'rev-parse' && args[3] === 'HEAD') {
      return { status: 0, stdout: 'deadbeef\n' }
    }
    if (sub === 'ls-remote') {
      return { status: 0, stdout: 'cafebabe\trefs/heads/main\n' }
    }
    if (sub === 'status') {
      return {
        status: 0,
        stdout: '?? untracked.txt\n\n M tracked.mts\r\nA  added.mts\n',
      }
    }
    if (sub === 'rev-parse' && args[3] === '--git-dir') {
      return { status: 0, stdout: '.git\n' }
    }
    return { status: 1, stdout: '' }
  })

  assert.deepEqual(sigWithRelativeGitDir, {
    head: 'deadbeef',
    originMain: 'cafebabe',
    trackedDirty: 2,
    indexLocked: true,
  })

  // Absolute git-dir pointing to a dir without index.lock
  const absGitDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-quiescence-abs-'))
  t.after(() => rmSync(absGitDir, { recursive: true, force: true }))

  const sigWithAbsoluteGitDir = readQuiescenceSignal(repoDir, (_cmd, args) => {
    if (args[2] === 'rev-parse' && args[3] === '--git-dir') {
      return { status: 0, stdout: `${absGitDir}\n` }
    }
    return { status: 1, stdout: '' }
  })

  assert.deepEqual(sigWithAbsoluteGitDir, {
    head: '',
    originMain: '',
    trackedDirty: 0,
    indexLocked: false,
  })
})

test('readQuiescenceSignal uses defaultRun when run is omitted and falls back to <repo>/.git on failed --git-dir', t => {
  const repoDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-quiescence-def-'))
  t.after(() => rmSync(repoDir, { recursive: true, force: true }))
  t.after(() => {
    mockState.spawnHandler = undefined
  })

  mockState.spawnHandler = (_cmd, args) => {
    if (args[2] === 'ls-remote') {
      return { status: 0, stdout: '' }
    }
    return { status: 1, stdout: '' }
  }

  assert.deepEqual(readQuiescenceSignal(repoDir), {
    head: '',
    originMain: '',
    trackedDirty: 0,
    indexLocked: false,
  })
})

test('isRepoQuiescent and signalsStable enforce pure quiescence and stability rules', () => {
  const clean = {
    head: 'aaa',
    originMain: 'bbb',
    trackedDirty: 0,
    indexLocked: false,
  }
  assert.equal(isRepoQuiescent(clean), true)
  assert.equal(isRepoQuiescent({ ...clean, trackedDirty: 1 }), false)
  assert.equal(isRepoQuiescent({ ...clean, indexLocked: true }), false)

  assert.equal(signalsStable(undefined, clean), false)
  assert.equal(signalsStable(clean, clean), true)
  assert.equal(signalsStable(clean, { ...clean, head: 'ccc' }), false)
  assert.equal(signalsStable(clean, { ...clean, originMain: 'ddd' }), false)
})

test('awaitQuiescence resets streak on dirty/moving samples and settles after needStable consecutive stable samples', async t => {
  mockState.sleepCalls.length = 0
  let now = 10_000
  t.mock.method(Date, 'now', () => now)
  mockState.onSleep = ms => {
    now += ms
  }
  t.after(() => {
    mockState.onSleep = undefined
  })

  const samples = [
    { head: 'h1', originMain: 'o1', trackedDirty: 0, indexLocked: false },
    { head: 'h1', originMain: 'o1', trackedDirty: 0, indexLocked: false },
    { head: 'h1', originMain: 'o1', trackedDirty: 1, indexLocked: false },
    { head: 'h2', originMain: 'o1', trackedDirty: 0, indexLocked: false },
    { head: 'h2', originMain: 'o1', trackedDirty: 0, indexLocked: false },
    { head: 'h2', originMain: 'o1', trackedDirty: 0, indexLocked: false },
    { head: 'h2', originMain: 'o1', trackedDirty: 0, indexLocked: false },
  ]
  let idx = 0
  const settled = await awaitQuiescence('/tmp/repo', {
    intervalMs: 25,
    needStable: 3,
    timeoutMs: 10_000,
    readSignal: () => samples[idx++]!,
  })

  assert.deepEqual(settled, {
    head: 'h2',
    originMain: 'o1',
    trackedDirty: 0,
    indexLocked: false,
  })
  assert.equal(idx, 7)
  assert.deepEqual(mockState.sleepCalls, [25, 25, 25, 25, 25, 25])
})

test('awaitQuiescence uses default options and returns undefined when deadline expires', async t => {
  const repoDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-quiescence-to-'))
  t.after(() => rmSync(repoDir, { recursive: true, force: true }))
  t.after(() => {
    mockState.spawnHandler = undefined
    mockState.onSleep = undefined
  })

  mockState.sleepCalls.length = 0
  let now = 10_000
  t.mock.method(Date, 'now', () => now)
  mockState.onSleep = ms => {
    now += ms
  }

  let tick = 0
  mockState.spawnHandler = (_cmd, args) => {
    if (args[2] === 'rev-parse' && args[3] === 'HEAD') {
      tick += 1
      return { status: 0, stdout: `sha-${tick}` }
    }
    return { status: 0, stdout: '' }
  }

  // With default options, timeoutMs is 90_000 and intervalMs is 300.
  const timedOut = await awaitQuiescence(repoDir)
  assert.equal(timedOut, undefined)
  assert.equal(mockState.sleepCalls.length, 300)
  assert.equal(mockState.sleepCalls[0], QUIESCENCE_POLL_MS)
})
