import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface BranchMockState {
  calls: SpawnCall[]
  handler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{ code?: number | null; stdout?: string | undefined }>
}

const MOCK_KEY = Symbol.for('vowen.test.prCareBranchMocks')
const mockState: BranchMockState = {
  calls: [],
  handler: async () => ({ code: 0, stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:pr-care-branch-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.prCareBranchMocks')]
          export async function spawn(command, args = [], options = {}) {
            state.calls.push({ command, args, options })
            return state.handler(command, args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/github/pr/care/branch.mts',
      ) &&
      specifier === '../../../process/child-process.mts'
    ) {
      return { shortCircuit: true, url: 'mock:pr-care-branch-child-process' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  fetchTrackingSha,
  leaseFlag,
  rebaseAndPush,
  runGit,
  squashToOne,
  trackingRefspec,
  worktreeFor,
} = await import('../../../../../../.vowen/scripts/github/pr/care/branch.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('runGit resolves stdout/exitCode and catches spawn errors', async () => {
  mockState.calls.length = 0
  mockState.handler = async () => ({ code: 0, stdout: 'abc123\n' })
  assert.deepEqual(await runGit('/repo', ['rev-parse', 'HEAD']), {
    exitCode: 0,
    stdout: 'abc123\n',
  })
  assert.deepEqual(mockState.calls, [
    {
      args: ['rev-parse', 'HEAD'],
      command: 'git',
      options: { cwd: '/repo', stdio: 'pipe', stdioString: true },
    },
  ])

  mockState.handler = async () => ({ code: null, stdout: undefined })
  assert.deepEqual(await runGit('/repo', ['status']), {
    exitCode: 0,
    stdout: '',
  })

  mockState.handler = async () => {
    throw Object.assign(new Error('bad git'), { code: 128, stdout: 'fatal' })
  }
  assert.deepEqual(await runGit('/repo', ['status']), {
    exitCode: 128,
    stdout: 'fatal',
  })

  mockState.handler = async () => {
    throw Object.assign(new Error('missing'), { code: 'ENOENT' })
  }
  assert.deepEqual(await runGit('/repo', ['status']), {
    exitCode: 1,
    stdout: '',
  })
})

test('trackingRefspec and leaseFlag format git refspec and lease flag', () => {
  assert.equal(
    trackingRefspec('feat/x'),
    '+refs/heads/feat/x:refs/remotes/origin/feat/x',
  )
  assert.equal(
    leaseFlag('feat/x', 'deadbeef'),
    '--force-with-lease=feat/x:deadbeef',
  )
})

test('fetchTrackingSha handles fetch failure, rev-parse failure, success, and default git', async () => {
  assert.equal(
    await fetchTrackingSha('/repo', 'feat', async () => ({
      exitCode: 1,
      stdout: '',
    })),
    undefined,
  )

  assert.equal(
    await fetchTrackingSha('/repo', 'feat', async (_cwd, args) =>
      args[0] === 'fetch'
        ? { exitCode: 0, stdout: '' }
        : { exitCode: 128, stdout: '' },
    ),
    undefined,
  )

  assert.equal(
    await fetchTrackingSha('/repo', 'feat', async (_cwd, args) =>
      args[0] === 'fetch'
        ? { exitCode: 0, stdout: '' }
        : { exitCode: 0, stdout: '  sha123  \n' },
    ),
    'sha123',
  )

  mockState.calls.length = 0
  mockState.handler = async (_cmd, args) =>
    args[0] === 'fetch'
      ? { code: 0, stdout: '' }
      : { code: 0, stdout: 'sha_default\n' }
  assert.equal(await fetchTrackingSha('/repo', 'feat'), 'sha_default')
  assert.equal(mockState.calls.length, 2)
})

test('worktreeFor parses porcelain output with LF/CRLF and handles missing/failed lists', async () => {
  assert.equal(
    await worktreeFor('/repo', 'feat', async () => ({
      exitCode: 1,
      stdout: '',
    })),
    undefined,
  )

  const porcelain = [
    'worktree /repo\nHEAD 111\nbranch refs/heads/main',
    'worktree /wt/feat\r\nHEAD 222\r\nbranch refs/heads/feat',
  ].join('\n\n')

  assert.equal(
    await worktreeFor('/repo', 'feat', async () => ({
      exitCode: 0,
      stdout: porcelain,
    })),
    '/wt/feat',
  )

  assert.equal(
    await worktreeFor('/repo', 'other', async () => ({
      exitCode: 0,
      stdout: porcelain,
    })),
    undefined,
  )

  assert.equal(
    await worktreeFor('/repo', 'feat', async () => ({
      exitCode: 0,
      stdout: 'HEAD 222\nbranch refs/heads/feat',
    })),
    undefined,
  )

  mockState.calls.length = 0
  mockState.handler = async () => ({ code: 0, stdout: porcelain })
  assert.equal(await worktreeFor('/repo', 'main'), '/repo')
})

test('rebaseAndPush skips when branch is missing on origin or local branch diverges', async () => {
  const missing = await rebaseAndPush({
    base: 'main',
    branch: 'feat',
    checkout: '/repo',
    git: async () => ({ exitCode: 1, stdout: '' }),
    scratchDir: '/scratch',
  })
  assert.deepEqual(missing, {
    branch: 'feat',
    detail: 'branch not found on origin',
    outcome: 'conflict-skipped',
  })

  const diverged = await rebaseAndPush({
    base: 'main',
    branch: 'feat',
    checkout: '/repo',
    git: async (_cwd, args) => {
      if (args[0] === 'fetch') {
        return { exitCode: 0, stdout: '' }
      }
      if (args[0] === 'rev-parse' && args[1] === 'refs/remotes/origin/feat') {
        return { exitCode: 0, stdout: 'remote-sha' }
      }
      if (args[0] === 'worktree') {
        return { exitCode: 0, stdout: '' }
      }
      if (args[0] === 'rev-parse' && args[1] === 'refs/heads/feat') {
        return { exitCode: 0, stdout: 'different-local-sha' }
      }
      return { exitCode: 1, stdout: '' }
    },
    scratchDir: '/scratch',
  })
  assert.deepEqual(diverged, {
    branch: 'feat',
    detail:
      'local branch differs from the fetched PR branch; resolve it before rebasing',
    outcome: 'conflict-skipped',
  })
})

test('rebaseAndPush handles worktree add failure and scratch worktree outcomes', async () => {
  const addFailed = await rebaseAndPush({
    base: 'main',
    branch: 'feat',
    checkout: '/repo',
    git: async (_cwd, args) => {
      if (args[0] === 'fetch') {
        return { exitCode: 0, stdout: '' }
      }
      if (args[0] === 'rev-parse' && args[1] === 'refs/remotes/origin/feat') {
        return { exitCode: 0, stdout: 'lease1' }
      }
      if (args[0] === 'worktree' && args[1] === 'list') {
        return { exitCode: 0, stdout: '' }
      }
      if (args[0] === 'rev-parse' && args[1] === 'refs/heads/feat') {
        return { exitCode: 1, stdout: '' }
      }
      if (args[0] === 'worktree' && args[1] === 'add') {
        return { exitCode: 1, stdout: '' }
      }
      return { exitCode: 0, stdout: '' }
    },
    scratchDir: '/scratch',
  })
  assert.deepEqual(addFailed, {
    branch: 'feat',
    detail: 'could not create a worktree',
    outcome: 'conflict-skipped',
  })

  const conflictCalls: string[] = []
  const conflict = await rebaseAndPush({
    base: 'main',
    branch: 'feat',
    checkout: '/repo',
    git: async (cwd, args) => {
      conflictCalls.push(`${cwd}:${args.join(' ')}`)
      if (args[0] === 'fetch') {
        return { exitCode: 0, stdout: '' }
      }
      if (args[0] === 'rev-parse' && args[1] === 'refs/remotes/origin/feat') {
        return { exitCode: 0, stdout: 'lease1' }
      }
      if (args[0] === 'worktree' && args[1] === 'list') {
        return { exitCode: 0, stdout: '' }
      }
      if (args[0] === 'rev-parse' && args[1] === 'refs/heads/feat') {
        return { exitCode: 0, stdout: 'lease1' }
      }
      if (args[0] === 'rebase' && args[1] === 'origin/main') {
        return { exitCode: 1, stdout: '' }
      }
      return { exitCode: 0, stdout: '' }
    },
    scratchDir: '/scratch',
  })
  assert.deepEqual(conflict, {
    branch: 'feat',
    detail: 'rebase conflict — aborted, resolve by hand',
    outcome: 'conflict-skipped',
  })
  assert.equal(conflictCalls.includes('/scratch:rebase --abort'), true)
  assert.equal(
    conflictCalls.includes('/repo:worktree remove --force /scratch'),
    true,
  )

  const upToDateCalls: string[] = []
  const upToDate = await rebaseAndPush({
    base: 'main',
    branch: 'feat',
    checkout: '/repo',
    git: async (cwd, args) => {
      upToDateCalls.push(`${cwd}:${args.join(' ')}`)
      if (args[0] === 'rev-parse' && args[1] === 'refs/remotes/origin/feat') {
        return { exitCode: 0, stdout: 'lease1' }
      }
      if (args[0] === 'worktree' && args[1] === 'list') {
        return { exitCode: 0, stdout: '' }
      }
      if (args[0] === 'rev-parse' && args[1] === 'refs/heads/feat') {
        return { exitCode: 1, stdout: '' }
      }
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
        return { exitCode: 0, stdout: 'lease1\n' }
      }
      return { exitCode: 0, stdout: '' }
    },
    scratchDir: '/scratch',
  })
  assert.deepEqual(upToDate, {
    branch: 'feat',
    detail: 'already on the base tip',
    outcome: 'up-to-date',
  })
  assert.equal(
    upToDateCalls.includes('/repo:worktree remove --force /scratch'),
    true,
  )

  const pushRejected = await rebaseAndPush({
    base: 'main',
    branch: 'feat',
    checkout: '/repo',
    git: async (_cwd, args) => {
      if (args[0] === 'rev-parse' && args[1] === 'refs/remotes/origin/feat') {
        return { exitCode: 0, stdout: 'lease1' }
      }
      if (args[0] === 'worktree' && args[1] === 'list') {
        return { exitCode: 0, stdout: '' }
      }
      if (args[0] === 'rev-parse' && args[1] === 'refs/heads/feat') {
        return { exitCode: 1, stdout: '' }
      }
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
        return { exitCode: 0, stdout: 'new-tip' }
      }
      if (args[0] === 'push') {
        return { exitCode: 1, stdout: '' }
      }
      return { exitCode: 0, stdout: '' }
    },
    scratchDir: '/scratch',
  })
  assert.deepEqual(pushRejected, {
    branch: 'feat',
    detail: 'push rejected — origin moved past the fetched lease',
    outcome: 'conflict-skipped',
  })
})

test('rebaseAndPush reuses existing worktree and pushes cleanly', async () => {
  const existingCalls: string[] = []
  const pushed = await rebaseAndPush({
    base: 'main',
    branch: 'feat',
    checkout: '/repo',
    git: async (cwd, args) => {
      existingCalls.push(`${cwd}:${args.join(' ')}`)
      if (args[0] === 'rev-parse' && args[1] === 'refs/remotes/origin/feat') {
        return { exitCode: 0, stdout: 'lease1' }
      }
      if (args[0] === 'worktree' && args[1] === 'list') {
        return {
          exitCode: 0,
          stdout: 'worktree /wt/feat\nbranch refs/heads/feat',
        }
      }
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
        return { exitCode: 0, stdout: 'new-tip' }
      }
      return { exitCode: 0, stdout: '' }
    },
    scratchDir: '/scratch',
  })
  assert.deepEqual(pushed, {
    branch: 'feat',
    detail: 'pushed onto origin/main',
    outcome: 'pushed',
  })
  assert.equal(
    existingCalls.some(c => c.includes('worktree remove')),
    false,
  )
  assert.equal(
    existingCalls.includes(
      '/wt/feat:push --force-with-lease=feat:lease1 origin feat',
    ),
    true,
  )

  mockState.calls.length = 0
  mockState.handler = async () => ({ code: 1, stdout: '' })
  assert.equal(
    (
      await rebaseAndPush({
        base: 'main',
        branch: 'feat',
        checkout: '/repo',
        scratchDir: '/scratch',
      })
    ).outcome,
    'conflict-skipped',
  )
  assert.equal(mockState.calls.length, 1)
})

test('squashToOne handles base failure, commit-tree failure, update-ref failure, and success', async () => {
  assert.deepEqual(
    await squashToOne({
      base: 'main',
      branch: 'feat',
      dir: '/wt/feat',
      git: async () => ({ exitCode: 1, stdout: '' }),
      message: 'feat: squash',
    }),
    { detail: 'origin/main is not resolvable', sha: undefined },
  )

  assert.deepEqual(
    await squashToOne({
      base: 'main',
      branch: 'feat',
      dir: '/wt/feat',
      git: async (_dir, args) =>
        args[0] === 'rev-parse'
          ? { exitCode: 0, stdout: 'base-sha' }
          : { exitCode: 1, stdout: '' },
      message: 'feat: squash',
    }),
    { detail: 'commit-tree failed (signing key?)', sha: undefined },
  )

  assert.deepEqual(
    await squashToOne({
      base: 'main',
      branch: 'feat',
      dir: '/wt/feat',
      git: async (_dir, args) => {
        if (args[0] === 'rev-parse') {
          return { exitCode: 0, stdout: 'base-sha' }
        }
        if (args[0] === 'commit-tree') {
          return { exitCode: 0, stdout: '123456789abcdef\n' }
        }
        return { exitCode: 1, stdout: '' }
      },
      message: 'feat: squash',
    }),
    { detail: 'update-ref failed', sha: undefined },
  )

  assert.deepEqual(
    await squashToOne({
      base: 'main',
      branch: 'feat',
      dir: '/wt/feat',
      git: async (_dir, args) => {
        if (args[0] === 'rev-parse') {
          return { exitCode: 0, stdout: 'base-sha' }
        }
        if (args[0] === 'commit-tree') {
          return { exitCode: 0, stdout: '123456789abcdef\n' }
        }
        return { exitCode: 0, stdout: '' }
      },
      message: 'feat: squash',
    }),
    { detail: 'minted 123456789', sha: '123456789abcdef' },
  )

  mockState.calls.length = 0
  mockState.handler = async () => ({ code: 1, stdout: '' })
  assert.deepEqual(
    await squashToOne({
      base: 'main',
      branch: 'feat',
      dir: '/wt/feat',
      message: 'feat: squash',
    }),
    { detail: 'origin/main is not resolvable', sha: undefined },
  )
  assert.equal(mockState.calls.length, 1)
})
