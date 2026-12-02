import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { gitSync } from '../../../../../.vowen/scripts/git/exec.mts'
import {
  createWorktreeWithCow,
  hasNoAbsoluteRepoSymlinks,
  parseDirtyTrackedPaths,
  parseRegularTrackedFiles,
} from '../../../../../.vowen/scripts/worktree/create/cow.mts'
import { inspectIgnoredWorktreeContent } from '../../../../../.vowen/scripts/worktree/safety.mts'

function createTempDir(t: test.TestContext): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'vowen-cow-wt-')))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function runGitChecked(cwd: string, args: readonly string[]): string {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' })
  assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`)
  return res.stdout.trim()
}

test('parseDirtyTrackedPaths handles modified, deleted, and rename/copy pairs', () => {
  const raw = [
    ' M src/a.mts',
    'D  src/b.mts',
    'R  src/new-name.mts',
    'src/old-name.mts',
    'C  src/copy.mts',
    'src/orig.mts',
    '',
  ].join('\0')

  const dirty = parseDirtyTrackedPaths(raw)
  assert.deepEqual([...dirty].toSorted(), [
    'src/a.mts',
    'src/b.mts',
    'src/copy.mts',
    'src/new-name.mts',
    'src/old-name.mts',
    'src/orig.mts',
  ])
})

test('parseRegularTrackedFiles keeps 100644/100755 blobs and skips symlinks/gitlinks', () => {
  const raw = [
    '100644 blob ' + 'a'.repeat(40) + '\tsrc/index.mts',
    '100755 blob ' + 'b'.repeat(40) + '\tscripts/run.sh',
    '120000 blob ' + 'c'.repeat(40) + '\tlink.txt',
    '160000 commit ' + 'd'.repeat(40) + '\tvendor/sub',
    '',
  ].join('\0')

  assert.deepEqual(parseRegularTrackedFiles(raw), [
    'src/index.mts',
    'scripts/run.sh',
  ])
})

test('hasNoAbsoluteRepoSymlinks accepts relative/external links and rejects repo-internal absolute links', t => {
  const root = createTempDir(t)
  const repo = path.join(root, 'repo')
  const nm = path.join(repo, 'node_modules')
  mkdirSync(path.join(nm, '@scope'), { recursive: true })
  symlinkSync('.pnpm/pkg', path.join(nm, 'pkg'))
  symlinkSync('/external/store/pkg', path.join(nm, '@scope', 'ext'))
  assert.equal(hasNoAbsoluteRepoSymlinks(repo, nm), true)

  symlinkSync(path.join(repo, 'packages', 'local'), path.join(nm, 'local-abs'))
  assert.equal(hasNoAbsoluteRepoSymlinks(repo, nm), false)
})

test('createWorktreeWithCow falls back cleanly when probe is unsupported or revision mismatches', () => {
  const calls: string[][] = []
  const okGit = () => ({
    pid: 1,
    output: [null, 'deadbeef'.repeat(5) + '\n', ''],
    stdout: 'deadbeef'.repeat(5) + '\n',
    stderr: '',
    status: 0,
    signal: null,
  })

  const unsupported = createWorktreeWithCow({
    repo: '/tmp/repo',
    directory: '/tmp/wt1',
    branch: 'work/wt1',
    revision: 'deadbeef'.repeat(5),
    probe: () => ({ supported: false, reason: 'cross-device' }),
    runGit: (_cwd, args) => {
      calls.push([...args])
      return okGit()
    },
  })
  assert.equal(unsupported.worktreeAdded, true)
  assert.equal(unsupported.cow.enabled, false)
  assert.equal(unsupported.cow.fallbackReason, 'cross-device')
  assert.equal(calls[0]?.[0], 'worktree')
  assert.equal(calls[0]?.[1], 'add')

  const mismatch = createWorktreeWithCow({
    repo: '/tmp/repo',
    directory: '/tmp/wt2',
    branch: 'work/wt2',
    revision: 'cafebabe'.repeat(5),
    probe: () => ({ supported: true, device: 1, method: 'cp-c' }),
    runGit: (_cwd, args) => {
      if (args[0] === 'rev-parse') {
        return okGit()
      }
      return {
        pid: 1,
        output: [null, '', ''],
        stdout: '',
        stderr: '',
        status: 0,
        signal: null,
      }
    },
  })
  assert.equal(mismatch.cow.enabled, false)
  assert.equal(mismatch.cow.fallbackReason, 'revision-mismatch')
})

test('createWorktreeWithCow creates clean APFS CoW worktree, isolates dirty/untracked files, hydrates ignored dirs, and passes sweeper', async t => {
  const root = createTempDir(t)
  const repo = path.join(root, 'repo')
  const wtDir = path.join(root, 'wt-cow')
  mkdirSync(repo, { recursive: true })

  runGitChecked(repo, ['init', '-b', 'main'])
  runGitChecked(repo, ['config', 'user.email', 'test@example.com'])
  runGitChecked(repo, ['config', 'user.name', 'Test User'])

  writeFileSync(
    path.join(repo, '.gitignore'),
    'target/\ndist/\nbuild/\nout/\nnode_modules/\n',
  )
  writeFileSync(path.join(repo, 'package.json'), '{"name":"cow-test"}\n')
  writeFileSync(path.join(repo, 'clean.txt'), 'clean-v1\n')
  writeFileSync(path.join(repo, 'dirty.txt'), 'committed-v1\n')
  writeFileSync(path.join(repo, 'exec.sh'), '#!/bin/sh\necho ok\n')
  chmodSync(path.join(repo, 'exec.sh'), 0o755)
  symlinkSync('clean.txt', path.join(repo, 'clean.link'))
  mkdirSync(path.join(repo, 'build'), { recursive: true })
  writeFileSync(path.join(repo, 'build', 'tracked.txt'), 'tracked-build\n')

  runGitChecked(repo, ['add', '-A'])
  runGitChecked(repo, ['add', '-f', 'build/tracked.txt'])
  runGitChecked(repo, ['-c', 'commit.gpgsign=false', 'commit', '-m', 'init'])
  const head = runGitChecked(repo, ['rev-parse', 'HEAD'])

  // Dirty tracked file + untracked secret in primary checkout
  writeFileSync(path.join(repo, 'dirty.txt'), 'dirty-uncommitted\n')
  writeFileSync(path.join(repo, 'secret.env'), 'TOKEN=secret\n')

  // Ignored reproducible dirs
  mkdirSync(path.join(repo, 'target', 'debug'), { recursive: true })
  writeFileSync(path.join(repo, 'target', 'debug', 'app.rlib'), 'rlib-bytes')
  mkdirSync(path.join(repo, 'dist'), { recursive: true })
  writeFileSync(path.join(repo, 'dist', 'bundle.cjs'), 'bundle-bytes')
  mkdirSync(path.join(repo, 'node_modules', '.pnpm', 'pkg@1.0.0'), {
    recursive: true,
  })
  writeFileSync(
    path.join(repo, 'node_modules', '.pnpm', 'pkg@1.0.0', 'index.js'),
    'module.exports = 1\n',
  )
  symlinkSync('.pnpm/pkg@1.0.0', path.join(repo, 'node_modules', 'pkg'))

  const outcome = createWorktreeWithCow({
    repo,
    directory: wtDir,
    branch: 'work/cow-test',
    revision: head,
    runGit: (cwd, args) => gitSync(args, { cwd }),
  })

  assert.equal(outcome.worktreeAdded, true)
  assert.equal(outcome.cow.enabled, true)
  assert.ok(outcome.cow.trackedCloned > 0)
  assert.ok(outcome.cow.hydratedDirs.includes('target'))
  assert.ok(outcome.cow.hydratedDirs.includes('dist'))
  assert.ok(outcome.cow.hydratedDirs.includes('node_modules'))
  assert.equal(outcome.cow.hydratedDirs.includes('build'), false)

  // Worktree is completely clean, dirty edit & untracked secret did not leak
  assert.equal(runGitChecked(wtDir, ['status', '--porcelain=v1']), '')
  assert.equal(
    readFileSync(path.join(wtDir, 'dirty.txt'), 'utf8'),
    'committed-v1\n',
  )
  assert.equal(existsSync(path.join(wtDir, 'secret.env')), false)
  assert.equal(lstatSync(path.join(wtDir, 'clean.link')).isSymbolicLink(), true)
  assert.equal(readlinkSync(path.join(wtDir, 'clean.link')), 'clean.txt')
  assert.equal(
    (lstatSync(path.join(wtDir, 'exec.sh')).mode & 0o111) !== 0,
    true,
  )

  // Independent inodes: editing cloned file never mutates primary checkout
  writeFileSync(path.join(wtDir, 'clean.txt'), 'edited-in-wt\n')
  assert.equal(readFileSync(path.join(repo, 'clean.txt'), 'utf8'), 'clean-v1\n')
  writeFileSync(path.join(wtDir, 'clean.txt'), 'clean-v1\n')

  // Sweeper safety check recognizes hydrated dirs as reproducible
  const safety = await inspectIgnoredWorktreeContent({
    candidatePath: wtDir,
    deadline: Date.now() + 30_000,
    now: Date.now(),
    retainedPaths: [],
    run: async (args, cwd) => {
      const r = spawnSync('git', args, { cwd, encoding: 'utf8' })
      return {
        code: r.status ?? 1,
        stdout: r.stdout ?? '',
        stderr: r.stderr ?? '',
      }
    },
  })
  assert.equal(safety, undefined)

  runGitChecked(repo, ['worktree', 'remove', wtDir])
})
