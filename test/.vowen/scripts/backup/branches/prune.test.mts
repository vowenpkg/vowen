import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import { vowenReposPath } from '../../../../../.vowen/scripts/check/member-ci-fires-on-push.mts'

interface CaptureCall {
  args: readonly string[]
  cmd: string
  cwd: string
}

interface PruneMockState {
  captureCalls: CaptureCall[]
  captureHandler: (
    cmd: string,
    args: readonly string[],
    cwd: string,
  ) => { code: number; stdout: string }
  repoRoot: string
}

const MOCK_KEY = Symbol.for('vowen.test.pruneMocks')
const initialTmp = mkdtempSync(path.join(os.tmpdir(), 'prune-test-root-'))
const mockState: PruneMockState = {
  captureCalls: [],
  captureHandler: () => ({ code: 0, stdout: '' }),
  repoRoot: path.join(initialTmp, 'vowen'),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:prune-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.pruneMocks')]
          export async function runCapture(cmd, args, cwd) {
            state.captureCalls.push({ cmd, args, cwd })
            return state.captureHandler(cmd, args, cwd)
          }
        `,
      }
    }
    if (url === 'mock:prune-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.pruneMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/backup/branches/prune.mts')
    ) {
      if (specifier === '../../registry/shared.mts') {
        return { shortCircuit: true, url: 'mock:prune-shared' }
      }
      if (specifier === '../../paths.mts') {
        return { shortCircuit: true, url: 'mock:prune-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  discoverBackupRefs,
  findUniqueContent,
  gitExecFor,
  pruneRepo,
  resolveDefaultBranch,
  resolveHistoryRootMs,
  resolveTargetDirs,
  runPrune,
  syncRemoteRefs,
} = await import('../../../../../.vowen/scripts/backup/branches/prune.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initialTmp, { force: true, recursive: true })
})

const DAY_MS = 24 * 60 * 60 * 1000
const NOW_MS = Date.UTC(2026, 7, 15, 12, 0, 0)

function unixSec(ms: number): string {
  return String(Math.floor(ms / 1000))
}

test('gitExecFor delegates to runCapture for git in repoDir', async () => {
  mockState.captureCalls.length = 0
  mockState.captureHandler = () => ({ code: 0, stdout: 'ok\n' })

  const exec = gitExecFor('/tmp/fake-repo')
  const res = await exec(['status', '--short'])
  assert.deepEqual(res, { code: 0, stdout: 'ok\n' })
  assert.deepEqual(mockState.captureCalls, [
    { args: ['status', '--short'], cmd: 'git', cwd: '/tmp/fake-repo' },
  ])
})

test('resolveDefaultBranch resolves via symbolic-ref, main, master, or throws', async () => {
  // 1. symbolic-ref succeeds with non-empty short name
  assert.equal(
    await resolveDefaultBranch('/repo', {
      exec: async () => ({ code: 0, stdout: 'origin/develop\n' }),
    }),
    'develop',
  )

  // 2. symbolic-ref returns empty after stripping remote; falls back to main
  assert.equal(
    await resolveDefaultBranch('/repo', {
      exec: async args => {
        if (args[0] === 'symbolic-ref') {
          return { code: 0, stdout: 'origin/\n' }
        }
        if (args[2] === 'refs/remotes/origin/main') {
          return { code: 0, stdout: 'sha' }
        }
        return { code: 1, stdout: '' }
      },
    }),
    'main',
  )

  // 3. symbolic-ref fails, main fails, master succeeds (uses default exec fallback)
  mockState.captureCalls.length = 0
  mockState.captureHandler = (_cmd, args) => {
    if (args[2] === 'refs/remotes/origin/master') {
      return { code: 0, stdout: 'sha' }
    }
    return { code: 1, stdout: '' }
  }
  assert.equal(await resolveDefaultBranch('/repo'), 'master')
  assert.equal(mockState.captureCalls.length, 3)

  // 4. All probes fail -> throws
  await assert.rejects(
    () =>
      resolveDefaultBranch('/repo', {
        exec: async () => ({ code: 1, stdout: '' }),
      }),
    /cannot resolve the default branch in \/repo/,
  )
})

test('syncRemoteRefs invokes git fetch --prune --quiet origin', async () => {
  mockState.captureCalls.length = 0
  mockState.captureHandler = () => ({ code: 0, stdout: '' })

  await syncRemoteRefs('/repo-sync')
  assert.deepEqual(mockState.captureCalls, [
    {
      args: ['fetch', '--prune', '--quiet', 'origin'],
      cmd: 'git',
      cwd: '/repo-sync',
    },
  ])
})

test('discoverBackupRefs queries remote and optional local refs, parses lines, and throws on failure', async () => {
  const seenArgs: string[][] = []
  const refsRemoteOnly = await discoverBackupRefs('/repo', {
    exec: async args => {
      seenArgs.push(args)
      return {
        code: 0,
        stdout: [
          '',
          'refs/remotes/origin/main\t1700000000',
          'refs/remotes/origin/incomplete',
          'refs/remotes/origin/backup-20260801-104615\t1700000100',
          'refs/remotes/origin/backup/reorder\t1700000200',
        ].join('\r\n'),
      }
    },
  })
  assert.deepEqual(seenArgs[0], [
    'for-each-ref',
    '--format=%(refname)%09%(committerdate:unix)',
    'refs/remotes/origin/backup*',
    'refs/remotes/origin/backup/*',
  ])
  assert.deepEqual(refsRemoteOnly, [
    { committedAtMs: 1_700_000_100 * 1000, name: 'backup-20260801-104615' },
    { committedAtMs: 1_700_000_200 * 1000, name: 'backup/reorder' },
  ])

  // With local: true and default exec fallback
  mockState.captureCalls.length = 0
  mockState.captureHandler = () => ({
    code: 0,
    stdout: 'refs/heads/backup/local-tip\t1700000300\n',
  })
  const refsLocal = await discoverBackupRefs('/repo', { local: true })
  assert.deepEqual(mockState.captureCalls[0]?.args, [
    'for-each-ref',
    '--format=%(refname)%09%(committerdate:unix)',
    'refs/remotes/origin/backup*',
    'refs/remotes/origin/backup/*',
    'refs/heads/backup*',
    'refs/heads/backup/*',
  ])
  assert.deepEqual(refsLocal, [
    { committedAtMs: 1_700_000_300 * 1000, name: 'backup/local-tip' },
  ])

  // Error from for-each-ref
  await assert.rejects(
    () =>
      discoverBackupRefs('/repo', {
        exec: async () => ({ code: 128, stdout: '' }),
      }),
    /git for-each-ref failed in \/repo/,
  )
})

test('findUniqueContent fails closed on diff error and parses NUL-separated paths on success', async () => {
  mockState.captureCalls.length = 0
  mockState.captureHandler = () => ({ code: 2, stdout: '' })
  assert.deepEqual(await findUniqueContent('/repo', 'backup-1', 'main'), [
    '<diff failed for backup-1; treating as unsafe>',
  ])

  const unique = await findUniqueContent('/repo', 'backup-1', 'main', {
    exec: async () => ({ code: 0, stdout: 'src/a.ts\0src/b.ts\0' }),
  })
  assert.deepEqual(unique, ['src/a.ts', 'src/b.ts'])
})

test('resolveHistoryRootMs returns 0 on error or invalid lines and picks oldest positive root', async () => {
  assert.equal(
    await resolveHistoryRootMs('/repo', 'main', {
      exec: async () => ({ code: 1, stdout: '' }),
    }),
    0,
  )

  mockState.captureCalls.length = 0
  mockState.captureHandler = () => ({
    code: 0,
    stdout: 'not-a-num\n0\n-5\n1700005000\n1700001000\n',
  })
  assert.equal(
    await resolveHistoryRootMs('/repo', 'main'),
    1_700_001_000 * 1000,
  )
})

test('pruneRepo handles kept, deleted, failed delete, dryRun, vetoed, and allowPreRoot refs', async t => {
  const rootMs = NOW_MS - 30 * DAY_MS
  const freshMs = NOW_MS - 1 * DAY_MS
  const oldCleanMs = NOW_MS - 20 * DAY_MS
  const oldFailDeleteMs = NOW_MS - 21 * DAY_MS
  const oldInHistoryVetoMs = NOW_MS - 22 * DAY_MS
  const preRootVetoMs = NOW_MS - 40 * DAY_MS

  const warnings: string[] = []
  t.mock.method(console, 'warn', (msg: string) => {
    warnings.push(msg)
  })

  const makeExec = (opts: { failDeleteFor?: string } = {}) => {
    const pushedDeletes: string[] = []
    const exec = async (args: string[]) => {
      if (args[0] === 'fetch') {
        return { code: 0, stdout: '' }
      }
      if (args[0] === 'symbolic-ref') {
        return { code: 0, stdout: 'origin/main\n' }
      }
      if (args[0] === 'log') {
        return { code: 0, stdout: `${unixSec(rootMs)}\n` }
      }
      if (args[0] === 'for-each-ref') {
        return {
          code: 0,
          stdout: [
            `refs/remotes/origin/backup-fresh\t${unixSec(freshMs)}`,
            `refs/remotes/origin/backup-clean\t${unixSec(oldCleanMs)}`,
            `refs/remotes/origin/backup-fail-del\t${unixSec(oldFailDeleteMs)}`,
            `refs/remotes/origin/backup-in-history\t${unixSec(oldInHistoryVetoMs)}`,
            `refs/remotes/origin/backup-pre-root\t${unixSec(preRootVetoMs)}`,
          ].join('\n'),
        }
      }
      if (args[0] === 'diff') {
        const ref = args[4]!
        if (ref === 'origin/backup-in-history') {
          return { code: 0, stdout: 'lost.ts\0' }
        }
        if (ref === 'origin/backup-pre-root') {
          return { code: 0, stdout: 'old-squashed.ts\0' }
        }
        return { code: 0, stdout: '' }
      }
      if (args[0] === 'push') {
        const name = args[3]!
        if (name === opts.failDeleteFor) {
          return { code: 1, stdout: '' }
        }
        pushedDeletes.push(name)
        return { code: 0, stdout: '' }
      }
      return { code: 1, stdout: '' }
    }
    return { exec, pushedDeletes }
  }

  // Real run without allowPreRoot: backup-fail-del fails push, both vetoes held
  const run1 = makeExec({ failDeleteFor: 'backup-fail-del' })
  const outcome1 = await pruneRepo('/repo', NOW_MS, {
    days: 14,
    exec: run1.exec,
    keep: 1,
  })
  assert.deepEqual(outcome1.deleted, ['backup-clean'])
  assert.deepEqual(run1.pushedDeletes, ['backup-clean'])
  assert.equal(outcome1.kept.length, 1)
  assert.equal(outcome1.kept[0]?.ref.name, 'backup-fresh')
  assert.deepEqual(outcome1.vetoed, [
    { name: 'backup-in-history', onlyOnBackup: ['lost.ts'], preRoot: false },
    {
      name: 'backup-pre-root',
      onlyOnBackup: ['old-squashed.ts'],
      preRoot: true,
    },
  ])
  assert.deepEqual(warnings, ['  failed to delete backup-fail-del (exit 1)'])

  // Dry run with allowPreRoot: pre-root veto cleared, in-history veto still held, no push
  const run2 = makeExec()
  const outcome2 = await pruneRepo('/repo', NOW_MS, {
    allowPreRoot: true,
    days: 14,
    dryRun: true,
    exec: run2.exec,
    keep: 1,
  })
  assert.deepEqual(outcome2.deleted, [
    'backup-clean',
    'backup-fail-del',
    'backup-pre-root',
  ])
  assert.deepEqual(run2.pushedDeletes, [])
  assert.deepEqual(outcome2.vetoed, [
    { name: 'backup-in-history', onlyOnBackup: ['lost.ts'], preRoot: false },
  ])
})

test('resolveTargetDirs resolves single repo or roster siblings and throws if roster missing', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'prune-targets-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const repoRoot = path.join(dir, 'vowen')
  mkdirSync(repoRoot, { recursive: true })

  assert.deepEqual(resolveTargetDirs(repoRoot), [repoRoot])
  assert.deepEqual(resolveTargetDirs(repoRoot, { all: false }), [repoRoot])

  assert.throws(
    () => resolveTargetDirs(repoRoot, { all: true }),
    /--all needs the synced vowen roster/,
  )

  const roster = vowenReposPath(repoRoot)
  mkdirSync(path.dirname(roster), { recursive: true })
  writeFileSync(
    roster,
    JSON.stringify({ repos: [{ name: 'repo-one' }, { name: 'repo-two' }] }),
  )

  assert.deepEqual(resolveTargetDirs(repoRoot, { all: true }), [
    path.join(dir, 'repo-one'),
    path.join(dir, 'repo-two'),
  ])
})

test('runPrune handles --repo, --all, missing dirs, vetoes (preRoot & non-preRoot), and errors', async t => {
  const repoRoot = mockState.repoRoot
  const sandbox = path.dirname(repoRoot)
  const siblingA = path.join(sandbox, 'repo-a')
  const siblingB = path.join(sandbox, 'repo-b')
  mkdirSync(repoRoot, { recursive: true })
  mkdirSync(siblingA, { recursive: true })
  mkdirSync(siblingB, { recursive: true })
  t.after(() => {
    rmSync(repoRoot, { force: true, recursive: true })
    rmSync(siblingA, { force: true, recursive: true })
    rmSync(siblingB, { force: true, recursive: true })
  })

  const roster = vowenReposPath(repoRoot)
  mkdirSync(path.dirname(roster), { recursive: true })
  writeFileSync(
    roster,
    JSON.stringify({
      repos: [
        { name: 'repo-a' },
        { name: 'repo-b' },
        { name: 'does-not-exist' },
      ],
    }),
  )

  const infos: string[] = []
  const warns: string[] = []
  const errors: string[] = []
  t.mock.method(console, 'info', (msg: string) => {
    infos.push(msg)
  })
  t.mock.method(console, 'warn', (msg: string) => {
    warns.push(msg)
  })
  t.mock.method(console, 'error', (msg: string) => {
    errors.push(msg)
  })
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  // Case 1: --repo with dry-run, keep, days, local, and non-preRoot veto only
  process.exitCode = 0
  mockState.captureCalls.length = 0
  mockState.captureHandler = (_cmd, args) => {
    if (args[0] === 'fetch') {
      return { code: 0, stdout: '' }
    }
    if (args[0] === 'symbolic-ref') {
      return { code: 0, stdout: 'origin/main\n' }
    }
    if (args[0] === 'log') {
      return { code: 0, stdout: `${unixSec(Date.now() - 40 * DAY_MS)}\n` }
    }
    if (args[0] === 'for-each-ref') {
      return {
        code: 0,
        stdout: `refs/remotes/origin/backup-held\t${unixSec(Date.now() - 20 * DAY_MS)}\n`,
      }
    }
    if (args[0] === 'diff') {
      return { code: 0, stdout: 'only.txt\0' }
    }
    return { code: 0, stdout: '' }
  }

  await runPrune([
    '--repo',
    'example-org/repo-a',
    '--dry-run',
    '--keep',
    '0',
    '--days',
    '1',
    '--local',
  ])
  assert.equal(process.exitCode, 0)
  assert.ok(
    warns.some(
      w =>
        w.includes('1 backup branch(es) held back') &&
        !w.includes('predate the current history root'),
    ),
  )

  // Case 2: --all with preRoot veto in repo-a, error in repo-b, and missing does-not-exist skipped
  warns.length = 0
  errors.length = 0
  process.exitCode = 0
  mockState.captureHandler = (_cmd, args, cwd) => {
    if (cwd === siblingB) {
      return { code: 1, stdout: '' }
    }
    if (args[0] === 'fetch') {
      return { code: 0, stdout: '' }
    }
    if (args[0] === 'symbolic-ref') {
      return { code: 0, stdout: 'origin/main\n' }
    }
    if (args[0] === 'log') {
      return { code: 0, stdout: `${unixSec(Date.now() - 10 * DAY_MS)}\n` }
    }
    if (args[0] === 'for-each-ref') {
      return {
        code: 0,
        stdout: `refs/remotes/origin/backup-preroot\t${unixSec(Date.now() - 30 * DAY_MS)}\n`,
      }
    }
    if (args[0] === 'diff') {
      return { code: 0, stdout: 'old.txt\0' }
    }
    return { code: 0, stdout: '' }
  }

  await runPrune(['--all', '--keep', '0', '--days', '1'])
  assert.equal(process.exitCode, 1)
  assert.ok(
    errors.some(e =>
      e.includes(`${siblingB}: cannot resolve the default branch`),
    ),
  )
  assert.ok(
    warns.some(
      w =>
        w.includes('1 backup branch(es) held back') &&
        w.includes('1 of them predate the current history root'),
    ),
  )

  // Case 3: default (no --repo, no --all), no vetoes, --allow-pre-root
  warns.length = 0
  errors.length = 0
  infos.length = 0
  process.exitCode = 0
  mockState.captureHandler = (_cmd, args) => {
    if (args[0] === 'fetch') {
      return { code: 0, stdout: '' }
    }
    if (args[0] === 'symbolic-ref') {
      return { code: 0, stdout: 'origin/main\n' }
    }
    if (args[0] === 'log') {
      return { code: 0, stdout: '' }
    }
    if (args[0] === 'for-each-ref') {
      return { code: 0, stdout: '' }
    }
    return { code: 0, stdout: '' }
  }

  await runPrune(['--allow-pre-root'])
  assert.equal(process.exitCode, 0)
  assert.deepEqual(warns, [])
  assert.deepEqual(errors, [])
  assert.ok(infos.some(line => line.includes('no backup branches')))
})
