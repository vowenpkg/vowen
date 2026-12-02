import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import type {
  StashEntry,
  StashGitExec,
  StashGitResult,
} from '../../../../../.vowen/scripts/backup/branches/stash-git.mts'
import type { StashVerdict } from '../../../../../.vowen/scripts/backup/branches/stash-policy.mts'

interface StashesMockState {
  overrideParseArgs:
    | ((config: unknown) => { values: Record<string, unknown> })
    | undefined
  setRepoRoot: (dir: string) => void
}

const MOCK_KEY = Symbol.for('vowen.test.stashesMocks')
const mockState: StashesMockState = {
  overrideParseArgs: undefined,
  setRepoRoot: () => undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:stashes-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.stashesMocks')]
          export let REPO_ROOT = '/nonexistent-vowen-test-root'
          state.setRepoRoot = dir => {
            REPO_ROOT = dir
          }
        `,
      }
    }
    if (url === 'mock:stashes-util') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { parseArgs as realParseArgs } from 'node:util'
          const state = globalThis[Symbol.for('vowen.test.stashesMocks')]
          export function parseArgs(config) {
            if (state.overrideParseArgs) {
              return state.overrideParseArgs(config)
            }
            return realParseArgs(config)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/backup/branches/stashes.mts')
    ) {
      if (specifier === '../../paths.mts') {
        return { shortCircuit: true, url: 'mock:stashes-paths' }
      }
      if (specifier === 'node:util') {
        return { shortCircuit: true, url: 'mock:stashes-util' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  STASH_FLAGS,
  archiveAndClassify,
  archiveStash,
  badStashFlagValueMessage,
  dropSupersededStashes,
  parseStashArgv,
  resolveStashFix,
  runStashes,
  sweepStashes,
  toKebabFlag,
  unknownStashFlagMessage,
  unknownStashFlags,
  unknownStashFlagsInArgv,
} = await import('../../../../../.vowen/scripts/backup/branches/stashes.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function makeEntry(overrides: Partial<StashEntry> = {}): StashEntry {
  return {
    index: 0,
    isoDate: '2026-04-01T12:00:00Z',
    sha: 'abcdef1234567890abcdef1234567890abcdef12',
    subject: 'WIP on main: test stash',
    ...overrides,
  }
}

function makeVerdict(overrides: Partial<StashVerdict> = {}): StashVerdict {
  return {
    evidence: 'reverse-applied',
    index: 0,
    reason: 'already-applied',
    sha: 'abcdef1234567890abcdef1234567890abcdef12',
    subject: 'WIP on main: test stash',
    superseded: true,
    ...overrides,
  }
}

function initGitRepo(dir: string): void {
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_AUTHOR_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  }
  const runGit = (args: string[]) => {
    const res = spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: gitEnv,
    })
    assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`)
  }
  runGit(['init'])
  writeFileSync(path.join(dir, 'tracked.txt'), 'initial\n')
  runGit(['add', 'tracked.txt'])
  runGit(['commit', '-m', 'init'])
}

test('archiveStash handles existing, pending dry-run, created, and failed states', async t => {
  const warnings: string[] = []
  t.mock.method(console, 'warn', (...args: unknown[]) => {
    warnings.push(args.map(String).join(' '))
  })

  const entry = makeEntry()
  const known = new Map([[entry.sha, 'refs/stash-archive/existing']])
  const execCalls: string[][] = []
  const exec: StashGitExec = async args => {
    execCalls.push(args)
    return { code: 0, stderr: '', stdout: '' }
  }

  assert.deepEqual(await archiveStash(entry, known, { fix: true }, exec), {
    archiveRef: 'refs/stash-archive/existing',
    archiveState: 'existing',
  })
  assert.equal(execCalls.length, 0)

  const emptyKnown = new Map<string, string>()
  const pending = await archiveStash(entry, emptyKnown, { fix: false }, exec)
  assert.equal(pending.archiveState, 'pending')
  assert.match(
    pending.archiveRef,
    /^refs\/stash-archive\/\d{8}-\d{6}-abcdef123456$/,
  )
  assert.equal(execCalls.length, 0)

  const created = await archiveStash(entry, emptyKnown, { fix: true }, exec)
  assert.deepEqual(created, {
    archiveRef: pending.archiveRef,
    archiveState: 'created',
  })
  assert.deepEqual(execCalls, [['update-ref', pending.archiveRef, entry.sha]])

  const failExecWithMsg: StashGitExec = async () => ({
    code: 1,
    stderr: 'lock error\n',
    stdout: '',
  })
  const failedWithMsg = await archiveStash(
    entry,
    emptyKnown,
    { fix: true },
    failExecWithMsg,
  )
  assert.equal(failedWithMsg.archiveState, 'failed')
  assert.match(warnings[0]!, /lock error/)

  const failExecNoStderr: StashGitExec = async () => ({
    code: 2,
    stderr: '   ',
    stdout: '',
  })
  const failedNoStderr = await archiveStash(
    entry,
    emptyKnown,
    { fix: true },
    failExecNoStderr,
  )
  assert.equal(failedNoStderr.archiveState, 'failed')
  assert.match(warnings[1]!, /no stderr/)
})

test('archiveAndClassify archives and classifies each stash entry', async () => {
  const entry0 = makeEntry({
    index: 0,
    sha: '1111111111111111111111111111111111111111',
  })
  const entry1 = makeEntry({
    index: 1,
    sha: '2222222222222222222222222222222222222222',
  })
  const exec: StashGitExec = async args => {
    if (args[0] === 'for-each-ref') {
      return {
        code: 0,
        stderr: '',
        stdout: `${entry0.sha}\trefs/stash-archive/old-${entry0.sha.slice(0, 12)}\n`,
      }
    }
    if (args[0] === 'update-ref') {
      return { code: 0, stderr: '', stdout: '' }
    }
    if (args[0] === 'stash' && args.includes('--name-only')) {
      return { code: 0, stderr: '', stdout: 'a.txt\0' }
    }
    if (args[0] === 'stash' && args.includes('-p')) {
      return { code: 0, stderr: '', stdout: 'diff --git a/a.txt b/a.txt\n' }
    }
    if (args[0] === 'apply') {
      return { code: args[3] === '-' ? 0 : 1, stderr: '', stdout: '' }
    }
    if (args[0] === 'ls-files') {
      return { code: 0, stderr: '', stdout: 'a.txt\0' }
    }
    return { code: 1, stderr: '', stdout: '' }
  }

  const archived = await archiveAndClassify(
    '/tmp/repo',
    [entry0, entry1],
    { fix: true },
    exec,
  )
  assert.equal(archived.length, 2)
  assert.equal(archived[0]!.archiveState, 'existing')
  assert.equal(archived[1]!.archiveState, 'created')
  assert.equal(archived[0]!.verdict.superseded, true)
})

test('dropSupersededStashes skips kept/failed/mismatched/errored and drops descending', async t => {
  const warnings: string[] = []
  t.mock.method(console, 'warn', (...args: unknown[]) => {
    warnings.push(args.map(String).join(' '))
  })

  const e0 = makeEntry({
    index: 0,
    sha: '0000000000000000000000000000000000000000',
  })
  const e1 = makeEntry({
    index: 1,
    sha: '1111111111111111111111111111111111111111',
  })
  const e2 = makeEntry({
    index: 2,
    sha: '2222222222222222222222222222222222222222',
  })
  const e3 = makeEntry({
    index: 3,
    sha: '3333333333333333333333333333333333333333',
  })
  const e4 = makeEntry({
    index: 4,
    sha: '4444444444444444444444444444444444444444',
  })
  const e5 = makeEntry({
    index: 5,
    sha: '5555555555555555555555555555555555555555',
  })

  const dropOrder: string[] = []
  const exec: StashGitExec = async (args): Promise<StashGitResult> => {
    if (args[0] === 'rev-parse') {
      const ref = args[1]
      if (ref === 'stash@{2}') {
        return { code: 0, stderr: '', stdout: 'different-sha\n' }
      }
      if (ref === 'stash@{3}') {
        return { code: 1, stderr: 'bad rev', stdout: '' }
      }
      if (ref === 'stash@{4}') {
        return { code: 0, stderr: '', stdout: `${e4.sha}\n` }
      }
      if (ref === 'stash@{5}') {
        return { code: 0, stderr: '', stdout: `${e5.sha}\n` }
      }
      return { code: 0, stderr: '', stdout: `${e0.sha}\n` }
    }
    if (args[0] === 'stash' && args[1] === 'drop') {
      const ref = args[2]!
      dropOrder.push(ref)
      if (ref === 'stash@{4}') {
        return { code: 1, stderr: '', stdout: '' }
      }
      if (ref === 'stash@{3}') {
        return { code: 1, stderr: 'drop failed', stdout: '' }
      }
      return { code: 0, stderr: '', stdout: '' }
    }
    return { code: 0, stderr: '', stdout: '' }
  }

  const dropped = await dropSupersededStashes(
    [
      {
        archiveRef: 'refs/stash-archive/0',
        archiveState: 'created',
        entry: e0,
        verdict: makeVerdict({
          index: 0,
          sha: e0.sha,
          superseded: false,
          reason: undefined,
        }),
      },
      {
        archiveRef: 'refs/stash-archive/1',
        archiveState: 'failed',
        entry: e1,
        verdict: makeVerdict({ index: 1, sha: e1.sha, superseded: true }),
      },
      {
        archiveRef: 'refs/stash-archive/2',
        archiveState: 'created',
        entry: e2,
        verdict: makeVerdict({ index: 2, sha: e2.sha, superseded: true }),
      },
      {
        archiveRef: 'refs/stash-archive/3',
        archiveState: 'created',
        entry: e3,
        verdict: makeVerdict({ index: 3, sha: e3.sha, superseded: true }),
      },
      {
        archiveRef: 'refs/stash-archive/4',
        archiveState: 'created',
        entry: e4,
        verdict: makeVerdict({ index: 4, sha: e4.sha, superseded: true }),
      },
      {
        archiveRef: 'refs/stash-archive/5',
        archiveState: 'existing',
        entry: e5,
        verdict: makeVerdict({ index: 5, sha: e5.sha, superseded: true }),
      },
    ],
    exec,
  )

  assert.deepEqual([...dropped], [5])
  assert.deepEqual(dropOrder, ['stash@{5}', 'stash@{4}'])
  assert.ok(warnings.some(w => w.includes('could not be written')))
  assert.ok(warnings.some(w => w.includes('different-sha')))
  assert.ok(warnings.some(w => w.includes('<nothing>')))
  assert.ok(warnings.some(w => w.includes('no stderr')))

  const warnings2: string[] = []
  t.mock.method(console, 'warn', (...args: unknown[]) => {
    warnings2.push(args.map(String).join(' '))
  })
  const execDropStderr: StashGitExec = async args => {
    if (args[0] === 'rev-parse') {
      return { code: 0, stderr: '', stdout: `${e0.sha}\n` }
    }
    return { code: 1, stderr: 'cannot drop', stdout: '' }
  }
  await dropSupersededStashes(
    [
      {
        archiveRef: 'refs/stash-archive/0',
        archiveState: 'created',
        entry: e0,
        verdict: makeVerdict({ index: 0, sha: e0.sha, superseded: true }),
      },
    ],
    execDropStderr,
  )
  assert.match(warnings2[0]!, /cannot drop/)
})

test('sweepStashes supports dry-run and --fix with injected exec and default exec', async t => {
  const e0 = makeEntry({
    index: 0,
    sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  })
  const e1 = makeEntry({
    index: 1,
    sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  })

  const createMockExec =
    (calls: string[][]): StashGitExec =>
    async args => {
      calls.push(args)
      if (args[0] === 'stash' && args[1] === 'list') {
        return {
          code: 0,
          stderr: '',
          stdout:
            `stash@{0}\t${e0.sha}\t${e0.isoDate}\tsuperseded\0` +
            `stash@{1}\t${e1.sha}\t${e1.isoDate}\tkept\0`,
        }
      }
      if (args[0] === 'for-each-ref') {
        return { code: 0, stderr: '', stdout: '' }
      }
      if (args[0] === 'stash' && args.includes('--name-only')) {
        return { code: 0, stderr: '', stdout: 'file.txt\0' }
      }
      if (args[0] === 'stash' && args.includes('-p')) {
        return { code: 0, stderr: '', stdout: 'patch\n' }
      }
      if (args[0] === 'apply') {
        const isEntry0 =
          calls.some(c => c[0] === 'stash' && c.includes(e0.sha)) &&
          !calls.some(c => c[0] === 'stash' && c.includes(e1.sha))
        return { code: isEntry0 ? 0 : 1, stderr: '', stdout: '' }
      }
      if (args[0] === 'ls-files') {
        return { code: 0, stderr: '', stdout: 'file.txt\0' }
      }
      if (args[0] === 'rev-parse') {
        return { code: 0, stderr: '', stdout: `${e0.sha}\n` }
      }
      return { code: 0, stderr: '', stdout: '' }
    }

  const dryCalls: string[][] = []
  const dryOutcome = await sweepStashes('/tmp/repo', {
    exec: createMockExec(dryCalls),
  })
  assert.equal(dryOutcome.dryRun, true)
  assert.equal(dryOutcome.rows.length, 2)
  assert.equal(dryOutcome.rows[0]!.archiveState, 'pending')
  assert.equal(dryOutcome.rows[0]!.dropped, true)
  assert.equal(dryOutcome.rows[1]!.dropped, false)

  const fixCalls: string[][] = []
  const fixOutcome = await sweepStashes('/tmp/repo', {
    exec: createMockExec(fixCalls),
    fix: true,
  })
  assert.equal(fixOutcome.dryRun, false)
  assert.equal(fixOutcome.rows[0]!.archiveState, 'created')
  assert.equal(fixOutcome.rows[0]!.dropped, true)
  assert.ok(fixCalls.some(c => c[0] === 'stash' && c[1] === 'drop'))

  const tempRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-stashes-empty-'))
  t.after(() => rmSync(tempRepo, { force: true, recursive: true }))
  initGitRepo(tempRepo)
  const emptyOutcome = await sweepStashes(tempRepo)
  assert.deepEqual(emptyOutcome, {
    dryRun: true,
    repoDir: tempRepo,
    rows: [],
  })
})

test('flag helpers validate, format, and parse stash CLI flags', () => {
  assert.equal(resolveStashFix({ dryRun: false, fix: true }), true)
  assert.equal(resolveStashFix({ dryRun: true, fix: true }), false)
  assert.equal(resolveStashFix({ dryRun: false, fix: false }), false)
  assert.equal(resolveStashFix({}), false)

  assert.deepEqual([...STASH_FLAGS], ['all', 'dry-run', 'fix', 'repo'])
  assert.equal(toKebabFlag('dryRun'), 'dry-run')
  assert.equal(toKebabFlag('dry-run'), 'dry-run')
  assert.equal(toKebabFlag('all'), 'all')

  assert.deepEqual(
    unknownStashFlags({
      all: true,
      dryRun: true,
      'dry-run': true,
      fix: true,
      repo: 'a/b',
    }),
    [],
  )
  assert.deepEqual(unknownStashFlags({ dryRunn: true, zFlag: 1, aFlag: 2 }), [
    'a-flag',
    'dry-runn',
    'z-flag',
  ])

  const unknownMsg = unknownStashFlagMessage(['--bogus', '-x'])
  assert.match(unknownMsg, /--bogus, -x/)
  assert.match(unknownMsg, /--dry-run/)

  const badValMsg = badStashFlagValueMessage('invalid option')
  assert.match(badValMsg, /--repo <name>/)
  assert.match(badValMsg, /invalid option/)

  assert.deepEqual(
    unknownStashFlagsInArgv([
      'positional',
      '-',
      '--fix',
      '--dry-run',
      '--repo=o/r',
      '--bogus=1',
      '-x',
      '--',
      '--after-dash',
    ]),
    ['--bogus', '-x'],
  )

  assert.deepEqual(
    { ...parseStashArgv(['--all', '--dry-run', '--fix', '--repo', 'o/r']) },
    { all: true, 'dry-run': true, fix: true, repo: 'o/r' },
  )
  assert.throws(() => parseStashArgv(['--dry-runn']), /--dry-runn/)
  assert.throws(() => parseStashArgv(['--fix=false']), /Bad flag value/)
  assert.throws(() => parseStashArgv(['--repo']), /Bad flag value/)

  assert.throws(
    () => parseStashArgv(123 as unknown as readonly string[]),
    /ERR_INVALID_ARG_TYPE|TypeError/,
  )
})

test('runStashes handles --repo, --all, --fix + --dry-run, kept stashes, missing dirs, and errors', async t => {
  const baseDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-run-stashes-'))
  t.after(() => {
    mockState.overrideParseArgs = undefined
    mockState.setRepoRoot('/nonexistent-vowen-test-root')
    rmSync(baseDir, { force: true, recursive: true })
  })

  const vowenDir = path.join(baseDir, 'vowen')
  const keptRepo = path.join(baseDir, 'kept-repo')
  const brokenDir = path.join(baseDir, 'broken-dir')
  mkdirSync(vowenDir, { recursive: true })
  mkdirSync(keptRepo, { recursive: true })
  mkdirSync(brokenDir, { recursive: true })

  initGitRepo(keptRepo)
  writeFileSync(path.join(keptRepo, 'tracked.txt'), 'changed\n')
  const stashRes = spawnSync(
    'git',
    ['stash', 'push', '-m', 'unsuperseded work'],
    { cwd: keptRepo, encoding: 'utf8' },
  )
  assert.equal(stashRes.status, 0, stashRes.stderr)

  const rosterDir = path.join(vowenDir, '.claude', 'skills', 'vowen', '_shared')
  mkdirSync(rosterDir, { recursive: true })
  writeFileSync(
    path.join(rosterDir, 'vowen-repos.json'),
    JSON.stringify({
      repos: [
        { name: 'kept-repo' },
        { name: 'missing-repo' },
        { name: 'broken-dir' },
      ],
    }),
  )

  mockState.setRepoRoot(vowenDir)

  const infos: string[] = []
  const warns: string[] = []
  const errors: string[] = []
  t.mock.method(console, 'info', (...args: unknown[]) => {
    infos.push(args.map(String).join(' '))
  })
  t.mock.method(console, 'warn', (...args: unknown[]) => {
    warns.push(args.map(String).join(' '))
  })
  t.mock.method(console, 'error', (...args: unknown[]) => {
    errors.push(args.map(String).join(' '))
  })

  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  await runStashes(['--all', '--fix', '--dry-run'])
  assert.equal(process.exitCode, 1)
  assert.ok(warns.some(w => w.includes('--dry-run and --fix were both given')))
  assert.ok(warns.some(w => w.includes('1 stash(es) kept')))
  assert.ok(errors.some(e => e.includes(brokenDir)))
  assert.ok(infos.some(i => i.includes(keptRepo)))

  infos.length = 0
  warns.length = 0
  errors.length = 0
  process.exitCode = 0
  await runStashes(['--repo', 'owner/kept-repo'])
  assert.equal(process.exitCode, 0)
  assert.ok(infos.some(i => i.includes(keptRepo)))
  assert.ok(warns.some(w => w.includes('1 stash(es) kept')))

  warns.length = 0
  initGitRepo(vowenDir)
  await runStashes([])
  assert.ok(infos.some(i => i.includes('no stashes')))
  assert.ok(!warns.some(w => w.includes('stash(es) kept')))

  mockState.overrideParseArgs = () => ({ values: { bogusFlag: true } })
  await assert.rejects(() => runStashes([]), /--bogus-flag/)
})
