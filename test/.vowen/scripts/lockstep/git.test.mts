import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as LockstepGitModule from '../../../../.vowen/scripts/lockstep/git.mts'
import type { Manifest } from '../../../../.vowen/scripts/lockstep/types.mts'

interface GitSyncCall {
  args: string[]
  options: Record<string, unknown>
}

interface SpawnSyncCall {
  args: string[]
  cmd: string
  options: Record<string, unknown>
}

interface MockState {
  gitSyncCalls: GitSyncCall[]
  gitSyncImpl?:
    | ((
        args: readonly string[],
        options?: Record<string, unknown>,
      ) => {
        error?: Error | undefined
        status: number | null
        stderr: string | Buffer
        stdout: string | Buffer
      })
    | undefined
  spawnSyncCalls: SpawnSyncCall[]
  spawnSyncImpl?:
    | ((
        cmd: string,
        args: readonly string[],
        options?: Record<string, unknown>,
      ) => {
        error?: Error | undefined
        status: number | null
        stderr: string | Buffer
        stdout: string | Buffer
      })
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.lockstep.git.test.mocks')
const mockState: MockState = {
  gitSyncCalls: [],
  spawnSyncCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const GIT_SCRIPT_PATH = path.join(SCRIPTS_DIR, 'lockstep/git.mts')
const GIT_SCRIPT_URL = pathToFileURL(GIT_SCRIPT_PATH).href
const QUERY = '?lockstep-git-test=1'

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const MOCK_GIT_EXEC_URL = `mock:lockstep-git-exec${QUERY}`
const MOCK_CHILD_URL = `mock:lockstep-git-child${QUERY}`

const WRAPPER_SOURCES = new Map<string, string>([
  [
    MOCK_GIT_EXEC_URL,
    `
import * as real from '${scriptUrl('git/exec.mts')}'
const state = globalThis[Symbol.for('vowen.lockstep.git.test.mocks')]
export function gitSync(args, options = {}) {
  state.gitSyncCalls.push({ args: [...args], options })
  if (state.gitSyncImpl) {
    return state.gitSyncImpl(args, options)
  }
  return { status: 0, stdout: '', stderr: '' }
}
export const GIT_DEFAULT_TIMEOUT_MS = real.GIT_DEFAULT_TIMEOUT_MS
export const GitLockError = real.GitLockError
export const gitSpawn = real.gitSpawn
`,
  ],
  [
    MOCK_CHILD_URL,
    `
import * as real from '${scriptUrl('process/child-process.mts')}'
const state = globalThis[Symbol.for('vowen.lockstep.git.test.mocks')]
export function spawnSync(cmd, args = [], options = {}) {
  state.spawnSyncCalls.push({ cmd, args: [...args], options })
  if (state.spawnSyncImpl) {
    return state.spawnSyncImpl(cmd, args, options)
  }
  return { status: 0, stdout: '', stderr: '' }
}
export const spawn = real.spawn
export const isSpawnError = real.isSpawnError
`,
  ],
])

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === GIT_SCRIPT_URL) {
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: MOCK_GIT_EXEC_URL }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: MOCK_CHILD_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const lockstepGit = (await import(GIT_SCRIPT_URL)) as typeof LockstepGitModule

function resetMocks(t: test.TestContext): void {
  mockState.gitSyncCalls = []
  mockState.gitSyncImpl = undefined
  mockState.spawnSyncCalls = []
  mockState.spawnSyncImpl = undefined
  t.after(() => {
    mockState.gitSyncCalls = []
    mockState.gitSyncImpl = undefined
    mockState.spawnSyncCalls = []
    mockState.spawnSyncImpl = undefined
  })
}

test('splitLines splits LF and CRLF output', () => {
  assert.deepEqual(lockstepGit.splitLines('a\r\nb\nc'), ['a', 'b', 'c'])
})

test('gitIn returns stdout on success and throws on error or non-zero status', t => {
  resetMocks(t)

  mockState.gitSyncImpl = () => ({
    status: 0,
    stderr: '',
    stdout: 'hello\n',
  })
  assert.equal(lockstepGit.gitIn('/tmp/sub', ['status', '-s']), 'hello\n')
  assert.deepEqual(mockState.gitSyncCalls[0], {
    args: ['-C', '/tmp/sub', 'status', '-s'],
    options: {},
  })

  const spawnErr = new Error('enoent git')
  mockState.gitSyncImpl = () => ({
    error: spawnErr,
    status: null,
    stderr: '',
    stdout: '',
  })
  assert.throws(() => lockstepGit.gitIn('/tmp/sub', ['status']), spawnErr)

  mockState.gitSyncImpl = () => ({
    status: 128,
    stderr: '  fatal: bad revision  \n',
    stdout: '',
  })
  assert.throws(
    () => lockstepGit.gitIn('/tmp/sub', ['rev-parse', 'HEAD']),
    /git rev-parse HEAD failed \(status 128\): fatal: bad revision/u,
  )
})

test('shaIsReachable and resolveCommitSha wrap cat-file and rev-parse', t => {
  resetMocks(t)

  const sha = 'a'.repeat(40)
  mockState.gitSyncImpl = () => ({ status: 0, stderr: '', stdout: '' })
  assert.equal(lockstepGit.shaIsReachable('/tmp/sub', sha), true)
  assert.deepEqual(mockState.gitSyncCalls[0]?.args, [
    '-C',
    '/tmp/sub',
    'cat-file',
    '-e',
    sha,
  ])

  mockState.gitSyncImpl = () => ({
    status: 1,
    stderr: 'missing',
    stdout: '',
  })
  assert.equal(lockstepGit.shaIsReachable('/tmp/sub', sha), false)

  const resolved = 'b'.repeat(40)
  mockState.gitSyncImpl = () => ({
    status: 0,
    stderr: '',
    stdout: `  ${resolved}\n`,
  })
  assert.equal(lockstepGit.resolveCommitSha('/tmp/sub', sha), resolved)
  assert.deepEqual(mockState.gitSyncCalls[2]?.args, [
    '-C',
    '/tmp/sub',
    'rev-parse',
    `${sha}^{commit}`,
  ])
})

test('fetchTagsQuiet returns true on status 0 and false on error, non-zero, or throw', t => {
  resetMocks(t)

  mockState.spawnSyncImpl = () => ({ status: 0, stderr: '', stdout: '' })
  assert.equal(lockstepGit.fetchTagsQuiet('/tmp/sub'), true)
  assert.deepEqual(mockState.spawnSyncCalls[0], {
    args: ['-C', '/tmp/sub', 'fetch', '--tags', '--quiet'],
    cmd: 'git',
    options: {
      stdio: ['ignore', 'ignore', 'pipe'],
      stdioString: true,
      timeout: 30_000,
    },
  })

  mockState.spawnSyncImpl = () => ({
    error: new Error('timed out'),
    status: 0,
    stderr: '',
    stdout: '',
  })
  assert.equal(lockstepGit.fetchTagsQuiet('/tmp/sub'), false)

  mockState.spawnSyncImpl = () => ({ status: 1, stderr: 'offline', stdout: '' })
  assert.equal(lockstepGit.fetchTagsQuiet('/tmp/sub'), false)

  mockState.spawnSyncImpl = () => {
    throw new Error('spawn blew up')
  }
  assert.equal(lockstepGit.fetchTagsQuiet('/tmp/sub'), false)
})

test('lsRemoteHead extracts 40-hex SHA or returns undefined on invalid/error output', t => {
  resetMocks(t)

  const headSha = '0123456789abcdef0123456789abcdef01234567'
  mockState.gitSyncImpl = () => ({
    status: 0,
    stderr: '',
    stdout: `${headSha}\tHEAD\n`,
  })
  assert.equal(lockstepGit.lsRemoteHead('/tmp/sub'), headSha)

  mockState.gitSyncImpl = () => ({
    status: 0,
    stderr: '',
    stdout: 'not-a-sha\tHEAD\n',
  })
  assert.equal(lockstepGit.lsRemoteHead('/tmp/sub'), undefined)

  mockState.gitSyncImpl = () => ({
    status: 0,
    stderr: '',
    stdout: '',
  })
  assert.equal(lockstepGit.lsRemoteHead('/tmp/sub'), undefined)

  mockState.gitSyncImpl = () => ({
    status: 128,
    stderr: 'remote unreachable',
    stdout: '',
  })
  assert.equal(lockstepGit.lsRemoteHead('/tmp/sub'), undefined)
})

test('isShallowRepo reads rev-parse output and fails closed to false', t => {
  resetMocks(t)

  mockState.gitSyncImpl = () => ({ status: 0, stderr: '', stdout: 'true\n' })
  assert.equal(lockstepGit.isShallowRepo('/tmp/sub'), true)

  mockState.gitSyncImpl = () => ({ status: 0, stderr: '', stdout: 'false\n' })
  assert.equal(lockstepGit.isShallowRepo('/tmp/sub'), false)

  mockState.gitSyncImpl = () => ({ status: 128, stderr: 'not git', stdout: '' })
  assert.equal(lockstepGit.isShallowRepo('/tmp/sub'), false)
})

test('driftCommitsSince parses commits preserving embedded tabs and returns [] on empty or error', t => {
  resetMocks(t)

  const sha1 = '1'.repeat(40)
  const sha2 = '2'.repeat(40)
  mockState.gitSyncImpl = () => ({
    status: 0,
    stderr: '',
    stdout: `${sha1}\tfix: handle\ttab\r\n${sha2}\tfeat: second\n`,
  })
  const commits = lockstepGit.driftCommitsSince('/tmp/sub', sha1, 'src/a.ts')
  assert.equal(commits.length, 2)
  assert.equal(Object.getPrototypeOf(commits[0]), null)
  assert.equal(commits[0]?.sha, sha1)
  assert.equal(commits[0]?.summary, 'fix: handle\ttab')
  assert.equal(commits[1]?.sha, sha2)
  assert.equal(commits[1]?.summary, 'feat: second')

  mockState.gitSyncImpl = () => ({
    status: 0,
    stderr: '',
    stdout: '   \n',
  })
  assert.deepEqual(
    lockstepGit.driftCommitsSince('/tmp/sub', sha1, 'src/a.ts'),
    [],
  )

  mockState.gitSyncImpl = () => ({
    status: 128,
    stderr: 'bad object',
    stdout: '',
  })
  assert.deepEqual(
    lockstepGit.driftCommitsSince('/tmp/sub', sha1, 'src/a.ts'),
    [],
  )
})

test('resolveUpstream returns upstream or records helpful unknown-alias message', () => {
  const manifestWithUpstreams: Manifest = {
    rows: [],
    upstreams: {
      acorn: {
        repo: 'https://github.com/acornjs/acorn',
        submodule: 'upstream/acorn',
      },
      estree: {
        repo: 'https://github.com/estree/estree',
        submodule: 'upstream/estree',
      },
    },
  }
  const messages: string[] = []
  assert.deepEqual(
    lockstepGit.resolveUpstream(manifestWithUpstreams, 'acorn', messages),
    {
      repo: 'https://github.com/acornjs/acorn',
      submodule: 'upstream/acorn',
    },
  )
  assert.deepEqual(messages, [])

  assert.equal(
    lockstepGit.resolveUpstream(manifestWithUpstreams, 'missing', messages),
    undefined,
  )
  assert.deepEqual(messages, [
    "unknown upstream alias 'missing' (known: acorn, estree)",
  ])

  const emptyMessages: string[] = []
  assert.equal(
    lockstepGit.resolveUpstream({ rows: [] }, 'missing', emptyMessages),
    undefined,
  )
  assert.deepEqual(emptyMessages, [
    "unknown upstream alias 'missing' (known: (none))",
  ])
})

test.after(() => {
  hooks.deregister()
})
