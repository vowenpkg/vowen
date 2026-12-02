import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'

import {
  canonicalEntriesEqual,
  canonicalGitText,
  canonicalPathIsSafe,
  readCanonicalGit,
  readCanonicalIndexEntry,
  readCanonicalTreeEntry,
} from '../../../../../../../template/base/universal/.git-hooks/_shared/canonical/git.mts'
import type {
  CanonicalGitRead,
  CanonicalGitResult,
} from '../../../../../../../template/base/universal/.git-hooks/_shared/canonical/git.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'canonical-git-'))
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

function runGit(cwd: string, args: string[]): string {
  const res = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_AUTHOR_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test',
    },
  })
  assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`)
  return res.stdout
}

test('canonicalPathIsSafe validates safe relative POSIX paths and rejects unsafe inputs', () => {
  assert.equal(canonicalPathIsSafe('a/b.txt'), true)
  assert.equal(canonicalPathIsSafe('file.mts'), true)

  assert.equal(canonicalPathIsSafe(''), false)
  assert.equal(canonicalPathIsSafe('a'.repeat(1024)), false)
  assert.equal(canonicalPathIsSafe('./a.txt'), false)
  assert.equal(canonicalPathIsSafe('a//b.txt'), false)
  assert.equal(canonicalPathIsSafe('/etc/passwd'), false)
  assert.equal(canonicalPathIsSafe('a\\b.txt'), false)
  assert.equal(canonicalPathIsSafe('a:b.txt'), false)
  assert.equal(canonicalPathIsSafe('a\nb.txt'), false)
  assert.equal(canonicalPathIsSafe('a/../b.txt'), false)
  assert.equal(canonicalPathIsSafe('..'), false)
  assert.equal(canonicalPathIsSafe('.'), false)
  assert.equal(canonicalPathIsSafe('.git/config'), false)
  assert.equal(canonicalPathIsSafe('sub/.GIT/hooks'), false)
})

test('canonicalEntriesEqual compares mode and content bytes', () => {
  assert.equal(
    canonicalEntriesEqual(
      { content: Buffer.from('abc'), mode: '100644', oid: 'a'.repeat(40) },
      { content: Buffer.from('abc'), mode: '100644', oid: 'b'.repeat(40) },
    ),
    true,
  )
  assert.equal(
    canonicalEntriesEqual(
      { content: Buffer.from('abc'), mode: '100644', oid: 'a'.repeat(40) },
      { content: Buffer.from('abc'), mode: '100755', oid: 'a'.repeat(40) },
    ),
    false,
  )
  assert.equal(
    canonicalEntriesEqual(
      { content: Buffer.from('abc'), mode: '100644', oid: 'a'.repeat(40) },
      { content: Buffer.from('xyz'), mode: '100644', oid: 'a'.repeat(40) },
    ),
    false,
  )
})

test('readCanonicalGit executes git, preserves index only when requested, and handles missing cwd', t => {
  const repo = makeTempDir(t)
  runGit(repo, ['init'])
  writeFileSync(path.join(repo, 'a.txt'), 'from-main-index\n', 'utf8')
  runGit(repo, ['add', 'a.txt'])

  const altIndex = path.join(repo, '.git', 'alt-index')
  const altEnv = {
    ...process.env,
    GIT_INDEX_FILE: altIndex,
  }
  const altStage = spawnSync(
    'git',
    [
      'update-index',
      '--add',
      '--cacheinfo',
      '100644',
      runGit(repo, ['hash-object', '-w', '--stdin']).trim(),
      'b.txt',
    ],
    {
      cwd: repo,
      encoding: 'utf8',
      env: altEnv,
    },
  )
  assert.equal(altStage.status, 0, altStage.stderr)

  const prevIndex = process.env['GIT_INDEX_FILE']
  const prevDir = process.env['GIT_DIR']
  process.env['GIT_INDEX_FILE'] = altIndex
  process.env['GIT_DIR'] = '/nonexistent-git-dir'
  t.after(() => {
    if (prevIndex === undefined) {
      delete process.env['GIT_INDEX_FILE']
    } else {
      process.env['GIT_INDEX_FILE'] = prevIndex
    }
    if (prevDir === undefined) {
      delete process.env['GIT_DIR']
    } else {
      process.env['GIT_DIR'] = prevDir
    }
  })

  const withoutPreserve = readCanonicalGit(repo, ['ls-files'])
  assert.equal(withoutPreserve.status, 0)
  assert.equal(
    Buffer.from(withoutPreserve.stdout).toString('utf8').trim(),
    'a.txt',
  )

  const withPreserve = readCanonicalGit(repo, ['ls-files'], {
    preserveIndex: true,
  })
  assert.equal(withPreserve.status, 0)
  assert.equal(
    Buffer.from(withPreserve.stdout).toString('utf8').trim(),
    'b.txt',
  )

  const hashed = readCanonicalGit(repo, ['hash-object', '--stdin'], {
    input: Buffer.from('hello git\n'),
  })
  assert.equal(hashed.status, 0)
  assert.match(
    Buffer.from(hashed.stdout).toString('utf8').trim(),
    /^[0-9a-f]{40}$/u,
  )

  const missingCwd = readCanonicalGit(path.join(repo, 'does-not-exist'), [
    'status',
  ])
  assert.equal(missingCwd.status, 1)
  assert.equal(missingCwd.stdout.length, 0)
})

test('canonicalGitText returns utf8 stdout on status 0 and undefined otherwise', () => {
  const okRead: CanonicalGitRead = (): CanonicalGitResult => ({
    status: 0,
    stdout: Buffer.from('hello'),
  })
  const failRead: CanonicalGitRead = (): CanonicalGitResult => ({
    status: 1,
    stdout: Buffer.from('ignored'),
  })

  assert.equal(canonicalGitText('/tmp', ['status'], okRead), 'hello')
  assert.equal(canonicalGitText('/tmp', ['status'], failRead), undefined)
})

test('readCanonicalIndexEntry and readCanonicalTreeEntry handle real git repos and edge cases', t => {
  const repo = makeTempDir(t)
  runGit(repo, ['init'])
  mkdirSync(path.join(repo, 'dir'), { recursive: true })
  writeFileSync(path.join(repo, 'dir/file.txt'), 'v1\n', 'utf8')
  writeFileSync(path.join(repo, 'dir/run.sh'), '#!/bin/sh\n', {
    mode: 0o755,
  })
  runGit(repo, ['add', 'dir/file.txt', 'dir/run.sh'])
  runGit(repo, ['commit', '--no-gpg-sign', '-m', 'init'])

  writeFileSync(path.join(repo, 'dir/file.txt'), 'v2\n', 'utf8')
  runGit(repo, ['add', 'dir/file.txt'])

  const indexEntry = readCanonicalIndexEntry(repo, 'dir/file.txt')
  assert.equal(indexEntry?.mode, '100644')
  assert.equal(Buffer.from(indexEntry?.content ?? []).toString('utf8'), 'v2\n')

  const execIndexEntry = readCanonicalIndexEntry(repo, 'dir/run.sh')
  assert.equal(execIndexEntry?.mode, '100755')

  const treeEntry = readCanonicalTreeEntry(repo, 'HEAD', 'dir/file.txt')
  assert.equal(treeEntry?.mode, '100644')
  assert.equal(Buffer.from(treeEntry?.content ?? []).toString('utf8'), 'v1\n')

  assert.equal(readCanonicalIndexEntry(repo, '../escape'), undefined)
  assert.equal(readCanonicalTreeEntry(repo, 'HEAD', '../escape'), undefined)
  assert.equal(readCanonicalIndexEntry(repo, 'missing.txt'), undefined)
  assert.equal(readCanonicalTreeEntry(repo, 'HEAD', 'missing.txt'), undefined)
  assert.equal(
    readCanonicalTreeEntry(repo, 'no-such-ref', 'dir/file.txt'),
    undefined,
  )
})

test('readCanonicalIndexEntry and readCanonicalTreeEntry reject mismatched paths, non-zero status, and failed cat-file', () => {
  const oid = 'a'.repeat(40)
  const indexFail: CanonicalGitRead = () => ({
    status: 1,
    stdout: Buffer.alloc(0),
  })
  assert.equal(readCanonicalIndexEntry('/tmp', 'a.txt', indexFail), undefined)

  const wrongPathIndex: CanonicalGitRead = () => ({
    status: 0,
    stdout: Buffer.from(`100644 ${oid} 0\tb.txt\0`),
  })
  assert.equal(
    readCanonicalIndexEntry('/tmp', 'a.txt', wrongPathIndex),
    undefined,
  )

  const catFileFail: CanonicalGitRead = (_root, args) => {
    if (args[0] === 'ls-files') {
      return {
        status: 0,
        stdout: Buffer.from(`100644 ${oid} 0\ta.txt\0`),
      }
    }
    if (args[0] === 'ls-tree') {
      return {
        status: 0,
        stdout: Buffer.from(`100644 blob ${oid}\ta.txt\0`),
      }
    }
    return { status: 1, stdout: Buffer.alloc(0) }
  }
  assert.equal(readCanonicalIndexEntry('/tmp', 'a.txt', catFileFail), undefined)
  assert.equal(
    readCanonicalTreeEntry('/tmp', 'HEAD', 'a.txt', catFileFail),
    undefined,
  )

  const wrongPathTree: CanonicalGitRead = () => ({
    status: 0,
    stdout: Buffer.from(`100644 blob ${oid}\tb.txt\0`),
  })
  assert.equal(
    readCanonicalTreeEntry('/tmp', 'HEAD', 'a.txt', wrongPathTree),
    undefined,
  )
})
