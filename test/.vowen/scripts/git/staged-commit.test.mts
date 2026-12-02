import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test, { after, beforeEach } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const STAGED_COMMIT_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../.vowen/scripts/git/staged-commit.mts',
      import.meta.url,
    ),
  ),
).href
const MOCK_KEY = Symbol.for('vowen.test.git.stagedCommit.mocks')

interface GitSyncReturn {
  error?: Error | undefined
  signal: NodeJS.Signals | null
  status: number | null
  stderr: Buffer | string | undefined
  stdout: Buffer | string
}

interface SpawnSyncReturn {
  status: number | null
}

interface StagedCommitMockState {
  acquireGitMutex: (
    repoDir: string,
  ) => Promise<(() => Promise<void>) | undefined>
  debugCalls: Array<{ message: string; ns: string }>
  gitCalls: Array<{ args: string[]; cwd: string | undefined }>
  gitSync: (
    args: readonly string[],
    options?: { cwd?: string },
  ) => GitSyncReturn
  loggerErrorCalls: string[]
  loggerFailCalls: string[]
  mutexReleaseCount: number
  spawnCalls: Array<{ args: string[]; cmd: string; cwd: string | undefined }>
  spawnSync: (
    cmd: string,
    args: readonly string[],
    options?: { cwd?: string },
  ) => SpawnSyncReturn
}

const defaultGitSync = (): GitSyncReturn => ({
  status: 0,
  signal: null,
  stdout: '',
  stderr: '',
})

const mockState: StagedCommitMockState = {
  acquireGitMutex: async () => async () => {
    mockState.mutexReleaseCount += 1
  },
  debugCalls: [],
  gitCalls: [],
  gitSync: defaultGitSync,
  loggerErrorCalls: [],
  loggerFailCalls: [],
  mutexReleaseCount: 0,
  spawnCalls: [],
  spawnSync: () => ({ status: 0 }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const LOGGER_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
const state = globalThis[Symbol.for('vowen.test.git.stagedCommit.mocks')]
const logger = {
  fail(msg) {
    state.loggerFailCalls.push(String(msg))
  },
  error(msg) {
    state.loggerErrorCalls.push(String(msg))
  },
}
export function getDefaultLogger() {
  return logger
}
`)}`

const DEBUG_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
const state = globalThis[Symbol.for('vowen.test.git.stagedCommit.mocks')]
export function debugNs(ns, message) {
  state.debugCalls.push({ ns, message })
}
`)}`

const CHILD_PROCESS_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
const state = globalThis[Symbol.for('vowen.test.git.stagedCommit.mocks')]
export function spawnSync(cmd, args, options) {
  state.spawnCalls.push({ cmd, args: [...args], cwd: options?.cwd })
  return state.spawnSync(cmd, args, options)
}
`)}`

const MUTEX_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
const state = globalThis[Symbol.for('vowen.test.git.stagedCommit.mocks')]
export function acquireGitMutex(repoDir) {
  return state.acquireGitMutex(repoDir)
}
`)}`

const EXEC_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
const state = globalThis[Symbol.for('vowen.test.git.stagedCommit.mocks')]
export function gitSync(args, options) {
  state.gitCalls.push({ args: [...args], cwd: options?.cwd })
  return state.gitSync(args, options)
}
export function stderrText(stderr) {
  if (typeof stderr === 'string') {
    return stderr
  }
  return stderr ? stderr.toString('utf8') : ''
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === STAGED_COMMIT_URL) {
      if (specifier === '../logger/default.mts') {
        return { shortCircuit: true, url: LOGGER_MOCK_URL }
      }
      if (specifier === '../debug/output.mts') {
        return { shortCircuit: true, url: DEBUG_MOCK_URL }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
      }
      if (specifier === './mutex.mts') {
        return { shortCircuit: true, url: MUTEX_MOCK_URL }
      }
      if (specifier === './exec.mts') {
        return { shortCircuit: true, url: EXEC_MOCK_URL }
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
  MAX_COMMIT_ATTEMPTS,
  changedPaths,
  commitArgs,
  commitPaths,
  hashPaths,
  isUnfixableFailure,
  readStagedCommitIdentity,
  reportCommitFailure,
  safelyReadStagedCommitIdentity,
  unstagePaths,
} = await import('../../../../.vowen/scripts/git/staged-commit.mts')

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const TREE_A = 'c'.repeat(40)

beforeEach(() => {
  mockState.acquireGitMutex = async () => async () => {
    mockState.mutexReleaseCount += 1
  }
  mockState.debugCalls.length = 0
  mockState.gitCalls.length = 0
  mockState.gitSync = defaultGitSync
  mockState.loggerErrorCalls.length = 0
  mockState.loggerFailCalls.length = 0
  mockState.mutexReleaseCount = 0
  mockState.spawnCalls.length = 0
  mockState.spawnSync = () => ({ status: 0 })
})

test('MAX_COMMIT_ATTEMPTS, isUnfixableFailure, and commitArgs enforce commit contracts', () => {
  assert.equal(MAX_COMMIT_ATTEMPTS, 2)

  assert.equal(isUnfixableFailure('error: gpg failed to sign (gpgsign)'), true)
  assert.equal(isUnfixableFailure('fatal: signingkey not configured'), true)
  assert.equal(isUnfixableFailure('staged index is empty'), true)
  assert.equal(isUnfixableFailure('refusing mass deletion'), true)
  assert.equal(isUnfixableFailure('fatal: not a git repository'), true)
  assert.equal(isUnfixableFailure('oxlint failed on file.ts'), false)

  assert.deepEqual(
    commitArgs({ paths: ['a.ts', 'b.ts'], message: 'feat: add thing' }),
    ['commit', '-S', '-m', 'feat: add thing', '-o', '--', 'a.ts', 'b.ts'],
  )
  assert.deepEqual(
    commitArgs({
      paths: ['a.ts'],
      message: 'fix: bug',
      body: 'Details here',
      sign: false,
    }),
    ['commit', '-m', 'fix: bug', '-m', 'Details here', '-o', '--', 'a.ts'],
  )
})

test('hashPaths, changedPaths, and unstagePaths handle empty, error, and populated path lists', () => {
  assert.deepEqual(hashPaths('/repo', []), new Map())
  assert.equal(mockState.gitCalls.length, 0)

  mockState.gitSync = () => ({
    status: 1,
    signal: null,
    stdout: '',
    stderr: 'err',
  })
  assert.deepEqual(hashPaths('/repo', ['a.ts']), new Map())

  mockState.gitSync = () => ({
    status: 0,
    signal: null,
    stdout: 'hash1\n\nhash3\n',
    stderr: '',
  })
  const hashes = hashPaths('/repo', ['a.ts', 'b.ts', 'c.ts'])
  assert.deepEqual(
    hashes,
    new Map([
      ['a.ts', 'hash1'],
      ['c.ts', 'hash3'],
    ]),
  )

  const before = new Map([
    ['a.ts', 'h1'],
    ['b.ts', 'h2'],
    ['c.ts', 'h3'],
  ])
  const afterHashes = new Map([
    ['a.ts', 'h1'],
    ['b.ts', 'h2-updated'],
  ])
  assert.deepEqual(changedPaths(before, afterHashes), ['b.ts', 'c.ts'])

  mockState.gitCalls.length = 0
  unstagePaths('/repo', [])
  assert.equal(mockState.gitCalls.length, 0)

  unstagePaths('/repo', ['a.ts', 'b.ts'])
  assert.deepEqual(mockState.gitCalls, [
    { args: ['restore', '--staged', '--', 'a.ts', 'b.ts'], cwd: '/repo' },
  ])
})

test('readStagedCommitIdentity and safelyReadStagedCommitIdentity validate log output and catch throws', () => {
  mockState.gitSync = () => ({
    status: 1,
    signal: null,
    stdout: '',
    stderr: '',
  })
  assert.equal(readStagedCommitIdentity('/repo', SHA_A), undefined)

  mockState.gitSync = () => ({
    status: 0,
    signal: null,
    stdout: `${SHA_B}\r\n${TREE_A}\r\n${SHA_A}\r\n`,
    stderr: '',
  })
  assert.deepEqual(readStagedCommitIdentity('/repo', SHA_A), {
    committedSha: SHA_B,
    committedTree: TREE_A,
  })

  mockState.gitSync = () => ({
    status: 0,
    signal: null,
    stdout: `not-a-sha\n${TREE_A}\n${SHA_A}\n`,
    stderr: '',
  })
  assert.equal(readStagedCommitIdentity('/repo', SHA_A), undefined)

  mockState.gitSync = () => ({
    status: 0,
    signal: null,
    stdout: `${SHA_B}\n${TREE_A}\ndifferent-parent\n`,
    stderr: '',
  })
  assert.equal(readStagedCommitIdentity('/repo', SHA_A), undefined)

  mockState.gitSync = () => {
    throw new Error('git crashed')
  }
  assert.equal(safelyReadStagedCommitIdentity('/repo', SHA_A), undefined)
})

test('commitPaths handles empty paths and busy mutex', async () => {
  const empty = await commitPaths('/repo', {
    paths: [],
    message: 'chore: empty',
  })
  assert.equal(empty.committed, false)
  assert.equal(empty.attempts, 0)
  assert.equal(empty.reason, 'no paths')

  mockState.acquireGitMutex = async () => undefined
  const busy = await commitPaths('/repo', {
    paths: ['a.ts'],
    message: 'chore: busy',
  })
  assert.equal(busy.committed, false)
  assert.equal(busy.attempts, 0)
  assert.match(busy.reason!, /git mutex busy/)
})

test('commitPaths lands commit on first attempt with mutexHeldByCaller and handles unresolved identity', async () => {
  let mutexCalled = false
  mockState.acquireGitMutex = async () => {
    mutexCalled = true
    return undefined
  }
  mockState.gitSync = args => {
    if (args[0] === 'rev-parse') {
      return { status: 0, signal: null, stdout: `${SHA_A}\n`, stderr: '' }
    }
    if (args[0] === 'log') {
      return {
        status: 0,
        signal: null,
        stdout: `${SHA_B}\n${TREE_A}\n${SHA_A}\n`,
        stderr: '',
      }
    }
    return defaultGitSync()
  }

  let candidateVerified = false
  const landed = await commitPaths('/repo', {
    paths: ['a.ts'],
    message: 'feat: land',
    mutexHeldByCaller: true,
    verifyCandidate: () => {
      candidateVerified = true
    },
  })
  assert.equal(mutexCalled, false)
  assert.equal(candidateVerified, true)
  assert.equal(landed.committed, true)
  assert.equal(landed.attempts, 1)
  assert.equal(landed.committedSha, SHA_B)
  assert.equal(landed.committedTree, TREE_A)
  assert.equal(landed.reason, undefined)
  assert.deepEqual(landed.fixedPaths, [])
  assert.ok(mockState.debugCalls.some(d => d.message.includes('landed 1 path')))

  mockState.acquireGitMutex = async () => async () => {
    mockState.mutexReleaseCount += 1
  }
  mockState.gitSync = args => {
    if (args[0] === 'rev-parse') {
      return { status: 1, signal: null, stdout: '', stderr: '' }
    }
    if (args[0] === 'log') {
      return { status: 1, signal: null, stdout: '', stderr: '' }
    }
    return defaultGitSync()
  }
  const unresolved = await commitPaths('/repo', {
    paths: ['a.ts'],
    message: 'feat: unresolved',
  })
  assert.equal(unresolved.committed, true)
  assert.match(unresolved.reason!, /identity is unresolved/)
  assert.equal(mockState.mutexReleaseCount, 1)
})

test('commitPaths stops immediately on verifyCandidate failure, unfixable failure, or no-op fix pass', async () => {
  mockState.acquireGitMutex = async () => async () => {
    mockState.mutexReleaseCount += 1
  }
  mockState.gitSync = args => {
    if (args[0] === 'commit') {
      return {
        status: null,
        signal: 'SIGTERM',
        error: new Error('timed out'),
        stdout: '',
        stderr: Buffer.from(''),
      }
    }
    return defaultGitSync()
  }

  const candidateFail = await commitPaths('/repo', {
    paths: ['a.ts'],
    message: 'feat: candidate',
    verifyCandidate: () => {},
  })
  assert.equal(candidateFail.committed, false)
  assert.equal(candidateFail.attempts, 1)
  assert.match(candidateFail.reason!, /Git commit timed out/)

  mockState.acquireGitMutex = async () => async () => {
    mockState.mutexReleaseCount += 1
  }
  mockState.gitSync = args => {
    if (args[0] === 'commit') {
      return {
        status: 1,
        signal: null,
        stdout: 'error: staged index is empty',
        stderr: '',
      }
    }
    return defaultGitSync()
  }
  const unfixable = await commitPaths('/repo', {
    paths: ['a.ts'],
    message: 'feat: unfixable',
  })
  assert.equal(unfixable.attempts, 1)
  assert.equal(unfixable.committed, false)
  assert.ok(
    mockState.debugCalls.some(d => d.message.includes('not lint-fixable')),
  )

  mockState.acquireGitMutex = async () => async () => {
    mockState.mutexReleaseCount += 1
  }
  mockState.gitSync = args => {
    if (args[0] === 'commit') {
      return {
        status: 1,
        signal: null,
        stdout: '',
        stderr: 'error: lint failed',
      }
    }
    if (args[0] === 'hash-object') {
      return { status: 0, signal: null, stdout: 'samehash\n', stderr: '' }
    }
    return defaultGitSync()
  }
  const noOpFix = await commitPaths('/repo', {
    paths: ['a.ts'],
    message: 'feat: noop',
  })
  assert.equal(noOpFix.attempts, 1)
  assert.equal(noOpFix.committed, false)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.deepEqual(mockState.spawnCalls[0]!.args, [
    '.vowen/scripts/lint.mts',
    '--fix',
    'a.ts',
  ])
  assert.ok(
    mockState.debugCalls.some(d => d.message.includes('changed nothing')),
  )
})

test('commitPaths runs fix pass, retries once, and handles both retry success and max-attempts failure', async () => {
  let commitAttempt = 0
  let hashCall = 0
  mockState.acquireGitMutex = async () => async () => {
    mockState.mutexReleaseCount += 1
  }
  mockState.gitSync = args => {
    if (args[0] === 'rev-parse') {
      return { status: 0, signal: null, stdout: `${SHA_A}\n`, stderr: '' }
    }
    if (args[0] === 'commit') {
      commitAttempt += 1
      if (commitAttempt === 1) {
        return {
          status: 1,
          signal: null,
          stdout: '',
          stderr: 'error: formatting issue',
        }
      }
      return { status: 0, signal: null, stdout: '', stderr: '' }
    }
    if (args[0] === 'hash-object') {
      hashCall += 1
      return {
        status: 0,
        signal: null,
        stdout: hashCall === 1 ? 'h1\nh2\n' : 'h1-fixed\nh2\n',
        stderr: '',
      }
    }
    if (args[0] === 'log') {
      return {
        status: 0,
        signal: null,
        stdout: `${SHA_B}\n${TREE_A}\n${SHA_A}\n`,
        stderr: '',
      }
    }
    return defaultGitSync()
  }

  const retriedSuccess = await commitPaths('/repo', {
    paths: ['a.ts', 'b.ts'],
    message: 'feat: retry',
  })
  assert.equal(retriedSuccess.committed, true)
  assert.equal(retriedSuccess.attempts, 2)
  assert.deepEqual(retriedSuccess.fixedPaths, ['a.ts'])

  hashCall = 0
  mockState.acquireGitMutex = async () => async () => {
    mockState.mutexReleaseCount += 1
  }
  mockState.gitSync = args => {
    if (args[0] === 'commit') {
      return {
        status: 1,
        signal: null,
        stdout: '',
        stderr: 'error: still broken',
      }
    }
    if (args[0] === 'hash-object') {
      hashCall += 1
      return {
        status: 0,
        signal: null,
        stdout: hashCall === 1 ? 'h1\n' : 'h2\n',
        stderr: '',
      }
    }
    return defaultGitSync()
  }

  const retriedFailure = await commitPaths('/repo', {
    paths: ['a.ts'],
    message: 'feat: retry fail',
  })
  assert.equal(retriedFailure.committed, false)
  assert.equal(retriedFailure.attempts, 2)
  assert.deepEqual(retriedFailure.fixedPaths, ['a.ts'])
  assert.match(retriedFailure.reason!, /still broken/)
})

test('commitPaths cleans up staged paths and releases mutex if staging throws', async () => {
  mockState.acquireGitMutex = async () => async () => {
    mockState.mutexReleaseCount += 1
  }
  mockState.gitSync = args => {
    if (args[0] === 'add') {
      throw new Error('add failed unexpectedly')
    }
    return defaultGitSync()
  }

  await assert.rejects(
    () => commitPaths('/repo', { paths: ['a.ts'], message: 'feat: throw' }),
    /add failed unexpectedly/,
  )
  assert.equal(mockState.mutexReleaseCount, 1)
  assert.ok(mockState.gitCalls.some(c => c.args[0] === 'restore'))
})

test('reportCommitFailure logs appropriate diagnostics for committed and failed results', () => {
  reportCommitFailure(
    {
      attempts: 1,
      committed: true,
      durationMs: 1,
      fixedPaths: [],
      timings: {
        candidate: 0,
        cleanup: 0,
        commitCommand: 0,
        identity: 0,
        lockWait: 0,
        staging: 0,
      },
      verification: 'unknown',
    },
    ['a.ts'],
  )
  reportCommitFailure(
    {
      attempts: 1,
      committed: true,
      durationMs: 1,
      fixedPaths: [],
      reason: 'custom unresolved',
      timings: {
        candidate: 0,
        cleanup: 0,
        commitCommand: 0,
        identity: 0,
        lockWait: 0,
        staging: 0,
      },
      verification: 'unknown',
    },
    ['a.ts'],
  )
  reportCommitFailure(
    {
      attempts: 2,
      committed: false,
      durationMs: 1,
      fixedPaths: [],
      reason: 'error: gate failed',
      timings: {
        candidate: 0,
        cleanup: 0,
        commitCommand: 0,
        identity: 0,
        lockWait: 0,
        staging: 0,
      },
      verification: 'unknown',
    },
    ['a.ts', 'b.ts'],
  )
  reportCommitFailure(
    {
      attempts: 1,
      committed: false,
      durationMs: 1,
      fixedPaths: [],
      timings: {
        candidate: 0,
        cleanup: 0,
        commitCommand: 0,
        identity: 0,
        lockWait: 0,
        staging: 0,
      },
      verification: 'unknown',
    },
    ['a.ts'],
  )

  assert.deepEqual(mockState.loggerFailCalls, [
    'Commit identity is unresolved.',
    'custom unresolved',
    'commit failed after 2 attempt(s) — 2 path(s) left unstaged, edits intact.',
    'commit failed after 1 attempt(s) — 1 path(s) left unstaged, edits intact.',
  ])
  assert.deepEqual(mockState.loggerErrorCalls, ['error: gate failed'])
})
