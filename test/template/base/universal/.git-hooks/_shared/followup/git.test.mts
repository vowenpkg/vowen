import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import {
  assertAllowedChanges,
  branch,
  canApply,
  changedFiles,
  git,
  gitEnvironment,
  gitPath,
  operationInProgress,
  regularFiles,
} from '../../../../../../../template/base/universal/.git-hooks/_shared/followup/git.mts'

function createRepo(t: test.TestContext): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-followup-git-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  git(root, ['init', '-b', 'main'])
  git(root, ['config', 'user.name', 'Test'])
  git(root, ['config', 'user.email', 'test@example.invalid'])
  git(root, ['config', 'commit.gpgsign', 'false'])
  return root
}

test('gitEnvironment strips inherited GIT_* vars and sets QUALITY_FOLLOWUP_WORKER', t => {
  const vars = [
    'GIT_DIR',
    'GIT_COMMON_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    'GIT_PREFIX',
  ] as const
  const previous = new Map<string, string | undefined>()
  for (const name of vars) {
    previous.set(name, process.env[name])
    process.env[name] = `/tmp/fake-${name}`
  }
  const prevWorker = process.env['QUALITY_FOLLOWUP_WORKER']
  t.after(() => {
    for (const [name, value] of previous) {
      if (value === undefined) {
        delete process.env[name]
      } else {
        process.env[name] = value
      }
    }
    if (prevWorker === undefined) {
      delete process.env['QUALITY_FOLLOWUP_WORKER']
    } else {
      process.env['QUALITY_FOLLOWUP_WORKER'] = prevWorker
    }
  })

  const env = gitEnvironment()
  for (const name of vars) {
    assert.equal(env[name], undefined)
  }
  assert.equal(env['QUALITY_FOLLOWUP_WORKER'], '1')
})

test('git, gitPath, branch, changedFiles, and regularFiles work across commits', t => {
  const root = createRepo(t)
  writeFileSync(path.join(root, 'a.txt'), 'one\n')
  git(root, ['add', '.'])
  git(root, ['commit', '-m', 'root commit'])
  const rootCommit = git(root, ['rev-parse', 'HEAD']).trim()

  assert.equal(branch(root), 'refs/heads/main')
  assert.deepEqual(changedFiles(root, rootCommit), ['a.txt'])
  assert.equal(
    git(root, ['hash-object', '--stdin'], 'hello\n').trim().length,
    40,
  )
  assert.equal(gitPath(root, 'HEAD'), path.resolve(root, '.git', 'HEAD'))

  writeFileSync(path.join(root, 'b.txt'), 'two\n')
  git(root, ['add', '.'])
  git(root, ['commit', '-m', 'second commit'])
  const secondCommit = git(root, ['rev-parse', 'HEAD']).trim()
  assert.deepEqual(changedFiles(root, secondCommit), ['b.txt'])

  mkdirSync(path.join(root, 'dir'))
  symlinkSync('a.txt', path.join(root, 'link.txt'))
  assert.deepEqual(
    regularFiles(root, ['a.txt', 'dir', 'link.txt', 'missing.txt']),
    ['a.txt'],
  )
  assert.throws(
    () => regularFiles(root, ['../outside.txt']),
    /Path outside checkout: \.\.\/outside\.txt/,
  )
})

test('operationInProgress and canApply handle clean, dirty, op-in-progress, and detached HEAD', t => {
  const root = createRepo(t)
  writeFileSync(path.join(root, 'a.txt'), 'one\n')
  git(root, ['add', '.'])
  git(root, ['commit', '-m', 'init'])
  const head = git(root, ['rev-parse', 'HEAD']).trim()

  assert.equal(operationInProgress(root), false)
  assert.equal(canApply(root, head, 'refs/heads/main'), true)
  assert.equal(canApply(root, head, 'refs/heads/other'), false)
  assert.equal(canApply(root, '0'.repeat(40), 'refs/heads/main'), false)

  writeFileSync(path.join(root, 'untracked.txt'), 'dirty\n')
  assert.equal(canApply(root, head, 'refs/heads/main'), false)
  rmSync(path.join(root, 'untracked.txt'))

  const mergeHead = gitPath(root, 'MERGE_HEAD')
  writeFileSync(mergeHead, `${head}\n`)
  assert.equal(operationInProgress(root), true)
  assert.equal(canApply(root, head, 'refs/heads/main'), false)
  rmSync(mergeHead)

  git(root, ['checkout', '--detach', 'HEAD'])
  assert.equal(canApply(root, head, 'refs/heads/main'), false)
})

test('assertAllowedChanges allows scoped edits and rejects outside or renamed paths', t => {
  const root = createRepo(t)
  writeFileSync(path.join(root, 'a.txt'), 'one\n')
  writeFileSync(path.join(root, 'b.txt'), 'two\n')
  git(root, ['add', '.'])
  git(root, ['commit', '-m', 'init'])

  writeFileSync(path.join(root, 'a.txt'), 'updated\n')
  assertAllowedChanges(root, ['a.txt'])

  assert.throws(
    () => assertAllowedChanges(root, ['b.txt']),
    /Tool changed a path outside the commit scope/,
  )

  git(root, ['checkout', '--', 'a.txt'])
  git(root, ['mv', 'a.txt', 'c.txt'])
  assert.throws(
    () => assertAllowedChanges(root, ['a.txt', 'c.txt']),
    /Tool changed a path outside the commit scope/,
  )
})
