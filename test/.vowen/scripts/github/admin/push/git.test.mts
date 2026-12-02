import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type {
  AdminPushDestination,
  GitResult,
} from '../../../../../../.vowen/scripts/github/admin/push/git.mts'

interface GitSyncMockCall {
  args: string[]
  options: Record<string, unknown>
}

interface GitSyncMockResponse {
  status: number | null
  stderr?: string | undefined
  stdout?: string | undefined
}

interface GitSpawnMockResponse {
  code?: number | null | undefined
  stderr?: string | undefined
  stdout?: string | undefined
  rejectWith?: unknown
}

interface GitTestMockState {
  commitTrackingResult: 'failed' | 'preserved' | 'updated'
  commitTrackingCalls: Array<{
    previousSha: string
    ref: string
    repoRoot: string
    sourceSha: string
    preparedValid: boolean
  }>
  gitSpawnCalls: GitSyncMockCall[]
  gitSpawnImpl:
    | ((
        args: string[],
        options: Record<string, unknown>,
      ) => Promise<GitSpawnMockResponse>)
    | undefined
  gitSyncCalls: GitSyncMockCall[]
  gitSyncImpl:
    | ((
        args: string[],
        options: Record<string, unknown>,
      ) => GitSyncMockResponse)
    | undefined
  scanFilesCalls: Array<{ commitSha: string; repoRoot: string }>
  scanFilesResult: number
}

const MOCK_KEY = Symbol.for('vowen.test.adminPushGitMocks')
const mockState: GitTestMockState = {
  commitTrackingResult: 'updated',
  commitTrackingCalls: [],
  gitSpawnCalls: [],
  gitSpawnImpl: undefined,
  gitSyncCalls: [],
  gitSyncImpl: undefined,
  scanFilesCalls: [],
  scanFilesResult: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:admin-push-git-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminPushGitMocks')]
          export function gitSync(args, options = {}) {
            state.gitSyncCalls.push({ args, options })
            if (!state.gitSyncImpl) {
              throw new Error('Unexpected unmocked gitSync call: ' + args.join(' '))
            }
            return state.gitSyncImpl(args, options)
          }
          export async function gitSpawn(args, options = {}) {
            state.gitSpawnCalls.push({ args, options })
            if (!state.gitSpawnImpl) {
              throw new Error('Unexpected unmocked gitSpawn call: ' + args.join(' '))
            }
            const response = await state.gitSpawnImpl(args, options)
            if (response && 'rejectWith' in response && response.rejectWith !== undefined) {
              throw response.rejectWith
            }
            return response
          }
        `,
      }
    }
    if (url === 'mock:admin-push-tracking-transaction') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminPushGitMocks')]
          export async function commitAdminPushTrackingRef(config) {
            const preparedValid = config.inspectPrepared()
            state.commitTrackingCalls.push({
              previousSha: config.previousSha,
              ref: config.ref,
              repoRoot: config.repoRoot,
              sourceSha: config.sourceSha,
              preparedValid,
            })
            return state.commitTrackingResult
          }
        `,
      }
    }
    if (url === 'mock:admin-push-file-scan') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminPushGitMocks')]
          export function scanFilesAtCommit(commitSha, repoRoot) {
            state.scanFilesCalls.push({ commitSha, repoRoot })
            return state.scanFilesResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/github/admin/push/git.mts')
    ) {
      if (specifier === '../../../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:admin-push-git-exec' }
      }
      if (specifier === './tracking/transaction.mts') {
        return {
          shortCircuit: true,
          url: 'mock:admin-push-tracking-transaction',
        }
      }
      if (
        specifier ===
        '../../../../../template/base/universal/.git-hooks/_shared/push/file-scan.mts'
      ) {
        return { shortCircuit: true, url: 'mock:admin-push-file-scan' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  parseAdminPushDestination,
  pushAdminBranch,
  pushRegularBranch,
  readAdminPushBranch,
  readAdminPushDestination,
  readAdminPushHead,
  readAdminPushRemoteSha,
  readAdminPushRemoteShaAsync,
  refreshAdminPushTrackingRef,
  verifyAdminPushHead,
} = await import('../../../../../../.vowen/scripts/github/admin/push/git.mts')

test.after(() => {
  hooks.deregister()
})

const SHA1_A = 'a'.repeat(40)
const SHA1_B = 'b'.repeat(40)
const SHA256_A = 'c'.repeat(64)

const DEST: AdminPushDestination = {
  host: 'github.com',
  owner: 'VowenOrg',
  pushUrl: 'https://github.com/VowenOrg/vowen-repo.git',
  repo: 'vowen-repo',
}

function makeTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-admin-push-git-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function resetMocks(): void {
  mockState.commitTrackingResult = 'updated'
  mockState.commitTrackingCalls = []
  mockState.gitSpawnCalls = []
  mockState.gitSpawnImpl = undefined
  mockState.gitSyncCalls = []
  mockState.gitSyncImpl = undefined
  mockState.scanFilesCalls = []
  mockState.scanFilesResult = 0
}

test('parseAdminPushDestination accepts valid GitHub HTTPS, SSH, and SCP remotes', () => {
  assert.deepEqual(
    parseAdminPushDestination('  https://GITHUB.COM/VowenOrg/vowen-repo.git  '),
    {
      host: 'github.com',
      owner: 'VowenOrg',
      pushUrl: 'https://github.com/VowenOrg/vowen-repo.git',
      repo: 'vowen-repo',
    },
  )
  assert.deepEqual(
    parseAdminPushDestination('git@github.com:VowenOrg/vowen-repo.git'),
    DEST,
  )
  assert.deepEqual(
    parseAdminPushDestination('github.com:/VowenOrg/vowen-repo'),
    DEST,
  )
  assert.deepEqual(
    parseAdminPushDestination('ssh://git@github.com/VowenOrg/vowen-repo.git'),
    DEST,
  )
  assert.deepEqual(
    parseAdminPushDestination('ssh://github.com/VowenOrg/vowen-repo'),
    DEST,
  )
})

test('parseAdminPushDestination rejects unsupported hosts, credentials, queries, hashes, and paths', () => {
  const rejected = [
    '',
    'not a url',
    'http://github.com/owner/repo.git',
    'git://github.com/owner/repo.git',
    'https://user@github.com/owner/repo.git',
    'https://:pass@github.com/owner/repo.git',
    'ssh://git:pass@github.com/owner/repo.git',
    'ssh://alice@github.com/owner/repo.git',
    'https://github.com/owner/repo?foo=1',
    'https://github.com/owner/repo#frag',
    'https://gitlab.com/owner/repo.git',
    'https://github.com/only-owner',
    'https://github.com/owner/repo/extra',
    'https://github.com/bad$owner/repo',
    'https://github.com/owner/bad$repo',
    'git@github.com:owner/repo?query',
    'git@github.com:owner/repo#hash',
    'git@github.com:owner\\repo',
  ]
  for (const remote of rejected) {
    assert.equal(parseAdminPushDestination(remote), undefined, remote)
  }
})

test('readAdminPushDestination uses defaultRunGit and handles errors and invalid URLs', t => {
  resetMocks()
  const repoRoot = makeTempRepo(t)

  mockState.gitSyncImpl = (args, options) => {
    assert.deepEqual(args, ['remote', 'get-url', '--push', 'origin'])
    assert.equal(options['cwd'], repoRoot)
    assert.equal(options['timeout'], 60_000)
    const env = options['env'] as Record<string, string>
    assert.equal(env['GH_PROMPT_DISABLED'], '1')
    assert.equal(env['GIT_TERMINAL_PROMPT'], '0')
    return {
      status: 0,
      stdout: 'git@github.com:VowenOrg/vowen-repo.git\n',
      stderr: '',
    }
  }
  assert.deepEqual(readAdminPushDestination(repoRoot), DEST)

  mockState.gitSyncImpl = () => ({
    status: null,
    stdout: undefined,
    stderr: undefined,
  })
  assert.throws(
    () => readAdminPushDestination(repoRoot),
    /Could not read origin's push destination.*Saw: git exit 1\./,
  )

  assert.throws(
    () =>
      readAdminPushDestination(repoRoot, {
        runGit: () => ({ code: 2, stdout: '', stderr: 'no origin\n' }),
      }),
    /Could not read origin's push destination.*Saw: no origin\./,
  )

  assert.throws(
    () =>
      readAdminPushDestination(repoRoot, {
        runGit: () => ({
          code: 0,
          stdout: 'https://user:pass@github.com/VowenOrg/vowen-repo.git',
          stderr: '',
        }),
      }),
    /Origin's push destination is unsupported\./,
  )
})

test('readAdminPushHead validates full SHA-1 and SHA-256 commits and rejects invalid states', t => {
  const repoRoot = makeTempRepo(t)

  assert.equal(
    readAdminPushHead(repoRoot, {
      runGit: args => {
        assert.deepEqual(args, ['rev-parse', '--verify', 'HEAD^{commit}'])
        return { code: 0, stdout: `${SHA1_A}\n`, stderr: '' }
      },
    }),
    SHA1_A,
  )

  assert.equal(
    readAdminPushHead(repoRoot, {
      runGit: () => ({ code: 0, stdout: `${SHA256_A}\n`, stderr: '' }),
    }),
    SHA256_A,
  )

  assert.throws(
    () =>
      readAdminPushHead(repoRoot, {
        runGit: () => ({ code: 0, stdout: 'abc1234', stderr: '' }),
      }),
    /Could not resolve the exact HEAD commit.*Saw: abc1234\./,
  )

  assert.throws(
    () =>
      readAdminPushHead(repoRoot, {
        runGit: () => ({ code: 128, stdout: '', stderr: 'bad revision' }),
      }),
    /Could not resolve the exact HEAD commit.*Saw: bad revision\./,
  )

  assert.throws(
    () =>
      readAdminPushHead(repoRoot, {
        runGit: () => ({ code: 3, stdout: '', stderr: '' }),
      }),
    /Could not resolve the exact HEAD commit.*Saw: git exit 3\./,
  )
})

test('readAdminPushBranch resolves valid branch names and rejects invalid or detached refs', t => {
  const repoRoot = makeTempRepo(t)

  assert.equal(
    readAdminPushBranch(repoRoot, {
      runGit: args => {
        if (args[0] === 'symbolic-ref') {
          return { code: 0, stdout: 'refs/heads/feat/admin-push\n', stderr: '' }
        }
        assert.deepEqual(args, [
          'check-ref-format',
          '--branch',
          'feat/admin-push',
        ])
        return { code: 0, stdout: '', stderr: '' }
      },
    }),
    'feat/admin-push',
  )

  assert.throws(
    () =>
      readAdminPushBranch(repoRoot, {
        runGit: () => ({ code: 1, stdout: '', stderr: '' }),
      }),
    /Saw: detached HEAD; wanted a local branch name\./,
  )

  assert.throws(
    () =>
      readAdminPushBranch(repoRoot, {
        runGit: () => ({ code: 128, stdout: '', stderr: 'not a git repo\n' }),
      }),
    /Saw: not a git repo; wanted a local branch name\./,
  )

  assert.throws(
    () =>
      readAdminPushBranch(repoRoot, {
        runGit: () => ({ code: 0, stdout: 'refs/tags/v1.0.0\n', stderr: '' }),
      }),
    /Saw: detached HEAD; wanted a local branch name\./,
  )

  for (const badBranch of [
    '-leading-dash',
    'bad..range',
    'bad@{ref}',
    'trailing-slash/',
    'trailing-dot.',
    'double//slash',
    'fails-check-ref-format',
  ]) {
    assert.throws(
      () =>
        readAdminPushBranch(repoRoot, {
          runGit: args => {
            if (args[0] === 'symbolic-ref') {
              return {
                code: 0,
                stdout: `refs/heads/${badBranch}\n`,
                stderr: '',
              }
            }
            return {
              code: badBranch === 'fails-check-ref-format' ? 1 : 0,
              stdout: '',
              stderr: '',
            }
          },
        }),
      new RegExp(`Saw: ${badBranch.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')};`),
    )
  }
})

test('readAdminPushRemoteSha and readAdminPushRemoteShaAsync parse ls-remote responses', async t => {
  resetMocks()
  const repoRoot = makeTempRepo(t)

  const sha = readAdminPushRemoteSha(DEST, 'main', repoRoot, {
    runGit: args => {
      assert.deepEqual(args, [
        '-c',
        'credential.helper=',
        '-c',
        'credential.helper=!gh auth git-credential',
        'ls-remote',
        '--refs',
        DEST.pushUrl,
        'refs/heads/main',
      ])
      return { code: 0, stdout: `${SHA1_A}\trefs/heads/main\n`, stderr: '' }
    },
  })
  assert.equal(sha, SHA1_A)

  assert.equal(
    readAdminPushRemoteSha(DEST, 'main', repoRoot, {
      runGit: () => ({ code: 0, stdout: '  \n', stderr: '' }),
    }),
    undefined,
  )

  assert.throws(
    () =>
      readAdminPushRemoteSha(DEST, 'main', repoRoot, {
        runGit: () => ({ code: 2, stdout: '', stderr: '' }),
      }),
    /Could not read the current default-branch commit.*Saw: git exit 2\./,
  )

  assert.throws(
    () =>
      readAdminPushRemoteSha(DEST, 'main', repoRoot, {
        runGit: () => ({ code: 1, stdout: '', stderr: 'auth failed' }),
      }),
    /Could not read the current default-branch commit.*Saw: auth failed\./,
  )

  for (const malformed of [
    `${SHA1_A} refs/heads/other`,
    `${SHA1_A} refs/heads/main extra-token`,
    `not-a-sha refs/heads/main`,
  ]) {
    assert.throws(
      () =>
        readAdminPushRemoteSha(DEST, 'main', repoRoot, {
          runGit: () => ({ code: 0, stdout: malformed, stderr: '' }),
        }),
      /Remote ref response is malformed\./,
    )
  }

  // Async with explicit runGitAsync
  assert.equal(
    await readAdminPushRemoteShaAsync(DEST, 'main', repoRoot, {
      runGitAsync: async () => ({
        code: 0,
        stdout: `${SHA256_A}\trefs/heads/main\n`,
        stderr: '',
      }),
    }),
    SHA256_A,
  )

  // Async with defaultRunGitAsync (success, null code, numeric rejection, non-numeric rejection)
  mockState.gitSpawnImpl = async (_args, options) => {
    assert.equal(options['cwd'], repoRoot)
    assert.equal(options['timeout'], 60_000)
    return { code: 0, stdout: `${SHA1_B}\trefs/heads/main\n`, stderr: '' }
  }
  assert.equal(
    await readAdminPushRemoteShaAsync(DEST, 'main', repoRoot),
    SHA1_B,
  )

  mockState.gitSpawnImpl = async () => ({
    code: null,
    stdout: undefined,
    stderr: undefined,
  })
  await assert.rejects(
    () => readAdminPushRemoteShaAsync(DEST, 'main', repoRoot),
    /Saw: git exit 1\./,
  )

  mockState.gitSpawnImpl = async () => ({
    rejectWith: { code: 128, stderr: 'network timeout', stdout: '' },
  })
  await assert.rejects(
    () => readAdminPushRemoteShaAsync(DEST, 'main', repoRoot),
    /Saw: network timeout\./,
  )

  mockState.gitSpawnImpl = async () => ({
    rejectWith: new Error('spawn ENOENT'),
  })
  await assert.rejects(
    () => readAdminPushRemoteShaAsync(DEST, 'main', repoRoot),
    /Saw: Error: spawn ENOENT\./,
  )
})

test('verifyAdminPushHead checks commit SHA format, GPG signature, and tree scan', t => {
  resetMocks()
  const repoRoot = makeTempRepo(t)

  assert.throws(
    () => verifyAdminPushHead(repoRoot, 'short-sha'),
    /The push source is not a full commit SHA\./,
  )

  assert.throws(
    () =>
      verifyAdminPushHead(repoRoot, SHA1_A, {
        runGit: () => ({ code: 1, stdout: '', stderr: '' }),
      }),
    /The pushed HEAD commit is unsigned or has an invalid signature.*Saw: git exit 1\./,
  )

  assert.throws(
    () =>
      verifyAdminPushHead(repoRoot, SHA1_A, {
        runGit: () => ({ code: 1, stdout: '', stderr: 'bad signature' }),
      }),
    /Saw: bad signature\./,
  )

  assert.throws(
    () =>
      verifyAdminPushHead(repoRoot, SHA1_A, {
        runGit: () => ({ code: 0, stdout: '', stderr: '' }),
        scanCommitTree: () => 2,
      }),
    /Admin push snapshot scan found 2 finding\(s\)\./,
  )

  // Default scanCommitTree (mocked scanFilesAtCommit) and defaultRunGit
  mockState.gitSyncImpl = args => {
    assert.deepEqual(args, ['verify-commit', SHA1_A])
    return { status: 0, stdout: '', stderr: '' }
  }
  mockState.scanFilesResult = 0
  verifyAdminPushHead(repoRoot, SHA1_A)
  assert.deepEqual(mockState.scanFilesCalls, [{ commitSha: SHA1_A, repoRoot }])
})

test('pushAdminBranch tries SSH first, falls back to HTTPS, and formats combined failure', t => {
  resetMocks()
  const repoRoot = makeTempRepo(t)
  const baseConfig = {
    branch: 'main',
    destination: DEST,
    expectedRemoteSha: SHA1_A,
    forceWithLease: true,
    repoRoot,
    sourceSha: SHA1_B,
  }

  // SSH succeeds with defaultRunGit (verifies 300s transfer timeout)
  mockState.gitSyncImpl = (args, options) => {
    assert.equal(options['timeout'], 300_000)
    assert.ok(
      args.includes(`--force-with-lease=refs/heads/main:${SHA1_A}`),
      'expected force-with-lease flag',
    )
    assert.ok(
      args.includes('git@github.com:VowenOrg/vowen-repo.git'),
      'expected SSH push url first',
    )
    return { status: 0, stdout: 'ok', stderr: '' }
  }
  assert.deepEqual(pushAdminBranch(baseConfig), {
    code: 0,
    stdout: 'ok',
    stderr: '',
  })

  // SSH fails, HTTPS succeeds (forceWithLease: false)
  const calls: string[][] = []
  const httpsSuccess = pushAdminBranch(
    { ...baseConfig, forceWithLease: false },
    {
      runGit: args => {
        calls.push([...args])
        if (calls.length === 1) {
          return { code: 1, stdout: '', stderr: 'ssh denied' }
        }
        return { code: 0, stdout: 'pushed', stderr: '' }
      },
    },
  )
  assert.equal(httpsSuccess.code, 0)
  assert.equal(calls.length, 2)
  assert.ok(!calls[0]!.some(a => a.startsWith('--force-with-lease')))
  assert.ok(calls[1]!.includes(DEST.pushUrl))

  // Both fail with stderr
  const bothFail = pushAdminBranch(baseConfig, {
    runGit: args =>
      args.includes(DEST.pushUrl)
        ? { code: 128, stdout: '', stderr: 'https error\n' }
        : { code: 255, stdout: '', stderr: 'ssh error\n' },
  })
  assert.equal(bothFail.code, 128)
  assert.equal(
    bothFail.stderr,
    'SSH push failed:\nssh error\nHTTPS fallback failed:\nhttps error',
  )

  // Both fail with empty stderr
  const bothFailEmpty = pushAdminBranch(baseConfig, {
    runGit: args =>
      args.includes(DEST.pushUrl)
        ? { code: 2, stdout: '', stderr: '' }
        : { code: 3, stdout: '', stderr: '' },
  })
  assert.equal(
    bothFailEmpty.stderr,
    'SSH push failed:\ngit exit 3\nHTTPS fallback failed:\ngit exit 2',
  )
})

test('pushRegularBranch pushes over HTTPS with optional force-with-lease', t => {
  resetMocks()
  const repoRoot = makeTempRepo(t)

  mockState.gitSyncImpl = (args, options) => {
    assert.equal(options['timeout'], 300_000)
    assert.deepEqual(args, [
      'push',
      '--no-follow-tags',
      `--force-with-lease=refs/heads/main:${SHA1_A}`,
      DEST.pushUrl,
      `${SHA1_B}:refs/heads/main`,
    ])
    return { status: 0, stdout: 'done', stderr: '' }
  }
  const res = pushRegularBranch({
    branch: 'main',
    destination: DEST,
    expectedRemoteSha: SHA1_A,
    forceWithLease: true,
    repoRoot,
    sourceSha: SHA1_B,
  })
  assert.equal(res.code, 0)

  const seenArgs: string[][] = []
  pushRegularBranch(
    {
      branch: 'main',
      destination: DEST,
      expectedRemoteSha: undefined,
      forceWithLease: true,
      repoRoot,
      sourceSha: SHA1_B,
    },
    {
      runGit: args => {
        seenArgs.push([...args])
        return { code: 0, stdout: '', stderr: '' }
      },
    },
  )
  assert.deepEqual(seenArgs[0], [
    'push',
    '--no-follow-tags',
    DEST.pushUrl,
    `${SHA1_B}:refs/heads/main`,
  ])
})

test('refreshAdminPushTrackingRef handles all validation, origin, snapshot, ancestor, and commit states', async t => {
  resetMocks()
  const repoRoot = makeTempRepo(t)
  const baseConfig = {
    branch: 'main',
    destination: DEST,
    repoRoot,
    sourceSha: SHA1_B,
  }
  const ref = 'refs/remotes/origin/main'

  // Invalid sourceSha
  assert.deepEqual(
    await refreshAdminPushTrackingRef({
      ...baseConfig,
      sourceSha: 'bad-sha',
    }),
    { status: 'skipped', ref, reason: 'invalid-ref' },
  )

  // Invalid ref format
  assert.deepEqual(
    await refreshAdminPushTrackingRef(baseConfig, {
      runGit: () => ({ code: 1, stdout: '', stderr: '' }),
    }),
    { status: 'skipped', ref, reason: 'invalid-ref' },
  )

  const makeGitStub = (
    overrides: Partial<Record<string, GitResult>>,
  ): ((args: readonly string[]) => GitResult) => {
    const defaults: Record<string, GitResult> = {
      'check-ref-format': { code: 0, stdout: '', stderr: '' },
      'remote get-url --all origin': {
        code: 0,
        stdout: 'https://github.com/vowenorg/vowen-repo.git\n',
        stderr: '',
      },
      'remote get-url --push --all origin': {
        code: 0,
        stdout: 'git@github.com:VowenOrg/vowen-repo.git\n',
        stderr: '',
      },
      'config --get-all remote.origin.fetch': {
        code: 0,
        stdout: '+refs/heads/*:refs/remotes/origin/*\n',
        stderr: '',
      },
      'symbolic-ref': { code: 1, stdout: '', stderr: '' },
      'rev-parse': { code: 0, stdout: `${SHA1_A}\n`, stderr: '' },
      'merge-base': { code: 0, stdout: '', stderr: '' },
    }
    const merged = { ...defaults, ...overrides }
    return args => {
      const joined = args.join(' ')
      if (joined.startsWith('check-ref-format')) {
        return merged['check-ref-format']!
      }
      if (joined in merged) {
        return merged[joined]!
      }
      return merged[args[0]!]!
    }
  }

  // Origin mismatches: fetch URL, push URL, fetch config non-zero, unexpected refspec
  assert.deepEqual(
    await refreshAdminPushTrackingRef(baseConfig, {
      runGit: makeGitStub({
        'remote get-url --all origin': {
          code: 0,
          stdout: 'https://github.com/other/repo.git',
          stderr: '',
        },
      }),
    }),
    { status: 'skipped', ref, reason: 'origin-mismatch' },
  )
  assert.deepEqual(
    await refreshAdminPushTrackingRef(baseConfig, {
      runGit: makeGitStub({
        'remote get-url --push --all origin': {
          code: 1,
          stdout: '',
          stderr: '',
        },
      }),
    }),
    { status: 'skipped', ref, reason: 'origin-mismatch' },
  )
  assert.deepEqual(
    await refreshAdminPushTrackingRef(baseConfig, {
      runGit: makeGitStub({
        'config --get-all remote.origin.fetch': {
          code: 1,
          stdout: '',
          stderr: '',
        },
      }),
    }),
    { status: 'skipped', ref, reason: 'origin-mismatch' },
  )
  assert.deepEqual(
    await refreshAdminPushTrackingRef(baseConfig, {
      runGit: makeGitStub({
        'config --get-all remote.origin.fetch': {
          code: 0,
          stdout: '+refs/heads/main:refs/remotes/upstream/main\n',
          stderr: '',
        },
      }),
    }),
    { status: 'skipped', ref, reason: 'origin-mismatch' },
  )

  // Snapshot errors and skips
  assert.deepEqual(
    await refreshAdminPushTrackingRef(baseConfig, {
      runGit: makeGitStub({
        'symbolic-ref': {
          code: 0,
          stdout: 'refs/remotes/origin/HEAD',
          stderr: '',
        },
      }),
    }),
    { status: 'skipped', ref, reason: 'symbolic-ref' },
  )
  assert.deepEqual(
    await refreshAdminPushTrackingRef(baseConfig, {
      runGit: makeGitStub({
        'symbolic-ref': { code: 2, stdout: '', stderr: '' },
      }),
    }),
    { status: 'failed', ref, reason: 'git-error' },
  )
  assert.deepEqual(
    await refreshAdminPushTrackingRef(baseConfig, {
      runGit: makeGitStub({
        'rev-parse': { code: 1, stdout: '', stderr: '' },
      }),
    }),
    { status: 'skipped', ref, reason: 'missing-ref' },
  )
  assert.deepEqual(
    await refreshAdminPushTrackingRef(baseConfig, {
      runGit: makeGitStub({
        'rev-parse': { code: 0, stdout: 'invalid-sha', stderr: '' },
      }),
    }),
    { status: 'failed', ref, reason: 'git-error' },
  )

  // Already current
  assert.deepEqual(
    await refreshAdminPushTrackingRef(baseConfig, {
      runGit: makeGitStub({
        'rev-parse': { code: 0, stdout: `${SHA1_B}\n`, stderr: '' },
      }),
    }),
    { status: 'current', ref },
  )

  // Ancestor checks
  assert.deepEqual(
    await refreshAdminPushTrackingRef(baseConfig, {
      runGit: makeGitStub({
        'merge-base': { code: 1, stdout: '', stderr: '' },
      }),
    }),
    { status: 'preserved', ref, reason: 'not-ancestor' },
  )
  assert.deepEqual(
    await refreshAdminPushTrackingRef(baseConfig, {
      runGit: makeGitStub({
        'merge-base': { code: 2, stdout: '', stderr: '' },
      }),
    }),
    { status: 'failed', ref, reason: 'git-error' },
  )

  // Default runGit (1000ms timeout) + default commitTrackingRef ('updated', 'preserved', 'failed')
  const stub = makeGitStub({})
  mockState.gitSyncImpl = (args, options) => {
    assert.equal(options['timeout'], 1000)
    const res = stub(args)
    return { status: res.code, stdout: res.stdout, stderr: res.stderr }
  }
  mockState.commitTrackingResult = 'updated'
  assert.deepEqual(await refreshAdminPushTrackingRef(baseConfig), {
    status: 'updated',
    ref,
  })
  assert.equal(mockState.commitTrackingCalls.length, 1)
  assert.equal(mockState.commitTrackingCalls[0]?.preparedValid, true)

  assert.deepEqual(
    await refreshAdminPushTrackingRef(baseConfig, {
      runGit: stub,
      commitTrackingRef: async () => 'preserved',
    }),
    { status: 'preserved', ref, reason: 'compare-failed' },
  )
  assert.deepEqual(
    await refreshAdminPushTrackingRef(baseConfig, {
      runGit: stub,
      commitTrackingRef: async () => 'failed',
    }),
    { status: 'failed', ref, reason: 'git-error' },
  )

  // Exception caught in try/catch
  assert.deepEqual(
    await refreshAdminPushTrackingRef(baseConfig, {
      runGit: () => {
        throw new Error('boom')
      },
    }),
    { status: 'failed', ref, reason: 'git-error' },
  )
})
