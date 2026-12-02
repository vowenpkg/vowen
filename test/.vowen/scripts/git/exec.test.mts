import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

interface ExecMockState {
  spawn?:
    | ((
        command: string,
        args?: readonly string[],
        options?: Record<string, unknown>,
      ) => Promise<{
        code: number | null
        signal: NodeJS.Signals | null
        stderr: string | Buffer
        stdout: string | Buffer
      }>)
    | undefined
  spawnSync?:
    | ((
        command: string,
        args?: readonly string[],
        options?: Record<string, unknown>,
      ) => {
        status: number | null
        stderr: string | Buffer | null
        stdout: string | Buffer | null
      })
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.git.exec.test.mocks')
const mockState: ExecMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const EXEC_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'git/exec.mts')).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const CHILD_PROCESS_MOCK_URL = 'mock:git-exec-child-process'

const WRAPPER_SOURCE = `
import * as real from '${CHILD_PROCESS_URL}'
const state = globalThis[Symbol.for('vowen.git.exec.test.mocks')]
export function spawn(command, args, options) {
  return state.spawn ? state.spawn(command, args, options) : real.spawn(command, args, options)
}
export function spawnSync(command, args, options) {
  return state.spawnSync ? state.spawnSync(command, args, options) : real.spawnSync(command, args, options)
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === EXEC_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === CHILD_PROCESS_URL) {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === CHILD_PROCESS_MOCK_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: WRAPPER_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
})

const execMod = await import('../../../../.vowen/scripts/git/exec.mts')

test.beforeEach(() => {
  mockState.spawn = undefined
  mockState.spawnSync = undefined
})

test('stderrText and isIndexLockStderr handle string, Buffer, and undefined', () => {
  assert.equal(execMod.stderrText(undefined), '')
  assert.equal(execMod.stderrText('plain error'), 'plain error')
  assert.equal(
    execMod.stderrText(Buffer.from('fatal: index.lock')),
    'fatal: index.lock',
  )

  assert.equal(execMod.isIndexLockStderr(undefined), false)
  assert.equal(execMod.isIndexLockStderr('fatal: bad revision'), false)
  assert.equal(execMod.isIndexLockStderr('Unable to create index.lock'), true)
  assert.equal(
    execMod.isIndexLockStderr(Buffer.from('Another git process: index.lock')),
    true,
  )
})

test('sleepSync blocks briefly without throwing', () => {
  execMod.sleepSync(1)
})

test('detectLockError throws GitLockError only for lock stderr and formats waitedMs', () => {
  execMod.detectLockError(['status'], 'nothing to commit')
  execMod.detectLockError(['status'], undefined)

  assert.throws(
    () => execMod.detectLockError(['add', 'a.txt'], 'fatal: index.lock exists'),
    err => {
      assert.ok(err instanceof execMod.GitLockError)
      assert.equal(err.name, 'GitLockError')
      assert.deepEqual(err.args, ['add', 'a.txt'])
      assert.match(err.message, /Where: git add a\.txt\./u)
      assert.doesNotMatch(err.message, /Waited:/u)
      return true
    },
  )

  assert.throws(
    () => execMod.detectLockError(['commit'], 'index.lock', { waitedMs: 500 }),
    err => {
      assert.ok(err instanceof execMod.GitLockError)
      assert.match(err.message, /Waited: 500ms for the lock to clear\./u)
      return true
    },
  )
})

test('withLockRetry retries only lock failures until cleared or budget exhausted', () => {
  // Immediate success with default options
  const immediate = execMod.withLockRetry(
    () => ({ stderr: '' }),
    r => r.stderr,
  )
  assert.equal(immediate.waitedMs, 0)

  // Non-lock error returns immediately without sleeping
  let nonLockSleeps = 0
  const nonLock = execMod.withLockRetry(
    () => ({ stderr: 'fatal: not a git repository' }),
    r => r.stderr,
    {
      budgetMs: 100,
      intervalMs: 25,
      sleep: () => {
        nonLockSleeps += 1
      },
    },
  )
  assert.equal(nonLock.waitedMs, 0)
  assert.equal(nonLockSleeps, 0)

  // Lock clears on third attempt
  let calls = 0
  const sleepCalls: number[] = []
  const retried = execMod.withLockRetry(
    () => {
      calls += 1
      return { stderr: calls < 3 ? 'fatal: index.lock' : '' }
    },
    r => r.stderr,
    {
      budgetMs: 100,
      intervalMs: 10,
      sleep: ms => {
        sleepCalls.push(ms)
      },
    },
  )
  assert.equal(calls, 3)
  assert.equal(retried.waitedMs, 20)
  assert.deepEqual(sleepCalls, [10, 10])

  // Budget exhausted returns last locked result
  let exhaustCalls = 0
  const exhausted = execMod.withLockRetry(
    () => {
      exhaustCalls += 1
      return { stderr: 'index.lock still held' }
    },
    r => r.stderr,
    {
      budgetMs: 20,
      intervalMs: 10,
      sleep: () => {},
    },
  )
  assert.equal(exhaustCalls, 3)
  assert.equal(exhausted.waitedMs, 20)
  assert.equal(exhausted.result.stderr, 'index.lock still held')
})

test('withLockRetryAsync retries lock failures and respects budget', async () => {
  const immediate = await execMod.withLockRetryAsync(
    async () => ({ stderr: '' }),
    r => r.stderr,
  )
  assert.equal(immediate.waitedMs, 0)

  let calls = 0
  const cleared = await execMod.withLockRetryAsync(
    async () => {
      calls += 1
      return { stderr: calls === 1 ? 'index.lock' : '' }
    },
    r => r.stderr,
    { budgetMs: 10, intervalMs: 1 },
  )
  assert.equal(calls, 2)
  assert.equal(cleared.waitedMs, 1)

  const exhausted = await execMod.withLockRetryAsync(
    async () => ({ stderr: 'index.lock' }),
    r => r.stderr,
    { budgetMs: 2, intervalMs: 1 },
  )
  assert.equal(exhausted.waitedMs, 2)
  assert.equal(exhausted.result.stderr, 'index.lock')
})

test('gitSpawn forwards defaults, custom options, and throws GitLockError on lock', async () => {
  let captured:
    | { cmd: string; args: readonly string[]; options: Record<string, unknown> }
    | undefined
  mockState.spawn = async (cmd, args = [], options = {}) => {
    captured = { cmd, args, options }
    return { code: 0, signal: null, stdout: 'ok', stderr: '' }
  }

  const res = await execMod.gitSpawn(['status', '--short'])
  assert.equal(res.stdout, 'ok')
  assert.equal(captured?.cmd, 'git')
  assert.deepEqual(captured?.args, ['status', '--short'])
  assert.equal(captured?.options['timeout'], execMod.GIT_DEFAULT_TIMEOUT_MS)
  assert.equal(captured?.options['stdioString'], true)
  assert.equal(captured?.options['throws'], false)

  await execMod.gitSpawn(['rev-parse', 'HEAD'], {
    cwd: '/tmp',
    env: { FOO: '1' },
    timeout: 1234,
    stdioString: false,
    lockRetryBudgetMs: 0,
  })
  assert.equal(captured?.options['cwd'], '/tmp')
  assert.deepEqual(captured?.options['env'], { FOO: '1' })
  assert.equal(captured?.options['timeout'], 1234)
  assert.equal(captured?.options['stdioString'], false)

  mockState.spawn = async () => ({
    code: 128,
    signal: null,
    stdout: '',
    stderr: 'fatal: Unable to create index.lock',
  })
  await assert.rejects(
    () => execMod.gitSpawn(['add', '.'], { lockRetryBudgetMs: 0 }),
    execMod.GitLockError,
  )
})

test('gitSync forwards defaults, custom options, throws GitLockError, and runs real git', () => {
  let captured:
    | { cmd: string; args: readonly string[]; options: Record<string, unknown> }
    | undefined
  mockState.spawnSync = (cmd, args = [], options = {}) => {
    captured = { cmd, args, options }
    return { status: 0, stdout: 'main\n', stderr: '' }
  }

  const res = execMod.gitSync(['branch', '--show-current'])
  assert.equal(res.stdout, 'main\n')
  assert.equal(captured?.cmd, 'git')
  assert.equal(captured?.options['timeout'], execMod.GIT_DEFAULT_TIMEOUT_MS)
  assert.equal(captured?.options['stdioString'], true)

  execMod.gitSync(['hash-object', '--stdin'], {
    cwd: '/tmp',
    env: { BAR: '2' },
    timeout: 5000,
    input: 'hello',
    maxBuffer: 1024,
    stdioString: false,
    lockRetryBudgetMs: 0,
  })
  assert.equal(captured?.options['input'], 'hello')
  assert.equal(captured?.options['maxBuffer'], 1024)
  assert.equal(captured?.options['stdioString'], false)

  mockState.spawnSync = () => ({
    status: 128,
    stdout: '',
    stderr: 'index.lock',
  })
  assert.throws(
    () => execMod.gitSync(['add', 'file'], { lockRetryBudgetMs: 0 }),
    execMod.GitLockError,
  )

  mockState.spawnSync = undefined
  const realVersion = execMod.gitSync(['--version'])
  assert.equal(realVersion.status, 0)
  assert.match(String(realVersion.stdout), /git version/u)
})

test('withIsolatedIndex sets and restores GIT_INDEX_FILE and cleans up temp dir', t => {
  const prev = process.env['GIT_INDEX_FILE']
  t.after(() => {
    if (prev === undefined) {
      delete process.env['GIT_INDEX_FILE']
    } else {
      process.env['GIT_INDEX_FILE'] = prev
    }
  })

  delete process.env['GIT_INDEX_FILE']
  let seenIndexPath = ''
  const result = execMod.withIsolatedIndex(() => {
    seenIndexPath = process.env['GIT_INDEX_FILE'] ?? ''
    assert.ok(seenIndexPath.endsWith(`${path.sep}index`))
    return 42
  })
  assert.equal(result, 42)
  assert.equal(process.env['GIT_INDEX_FILE'], undefined)

  const existingDir = mkdtempSync(path.join(os.tmpdir(), 'git-exec-existing-'))
  t.after(() => rmSync(existingDir, { recursive: true, force: true }))
  const existingIndex = path.join(existingDir, 'idx')
  process.env['GIT_INDEX_FILE'] = existingIndex

  assert.throws(() => {
    execMod.withIsolatedIndex(() => {
      assert.notEqual(process.env['GIT_INDEX_FILE'], existingIndex)
      throw new Error('boom')
    })
  }, /boom/u)
  assert.equal(process.env['GIT_INDEX_FILE'], existingIndex)
})
