import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'

import {
  matchesMergeParentIndex,
  matchesTemplateTwin,
  scanCanonicalForkPaths,
  templateTwinPaths,
} from '../../../../../../../template/base/universal/.git-hooks/_shared/canonical/fork-scan.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'canonical-fork-scan-'))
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

function writeRepoFile(
  root: string,
  relPath: string,
  content: string,
  mode = 0o644,
): void {
  const fullPath = path.join(root, relPath)
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, { mode })
}

test('templateTwinPaths enumerates universal, generated universal, and existing conditional/override roots', t => {
  const repo = makeTempDir(t)
  mkdirSync(path.join(repo, 'template/generated/universal'), {
    recursive: true,
  })
  mkdirSync(path.join(repo, 'template/base/conditional/test'), {
    recursive: true,
  })
  mkdirSync(path.join(repo, 'template/overrides/vowen-cli'), {
    recursive: true,
  })

  const paths = templateTwinPaths(repo, '.github/ci.yml')
  assert.deepEqual(paths, [
    path.join(repo, 'template/base/universal/.github/ci.yml'),
    path.join(repo, 'template/generated/universal/.github/ci.yml'),
    path.join(repo, 'template/base/conditional/test/.github/ci.yml'),
    path.join(repo, 'template/overrides/vowen-cli/.github/ci.yml'),
  ])
})

test('matchesTemplateTwin compares mode, file type, and string or binary content', t => {
  const repo = makeTempDir(t)
  // Directory at candidate path should be skipped.
  mkdirSync(path.join(repo, 'template/base/universal/a.txt'), {
    recursive: true,
  })
  writeRepoFile(
    repo,
    'template/base/conditional/cap/a.txt',
    'hello twin\n',
    0o644,
  )
  writeRepoFile(
    repo,
    'template/base/universal/run.sh',
    '#!/bin/sh\necho ok\n',
    0o755,
  )

  assert.equal(matchesTemplateTwin(repo, 'a.txt', 'hello twin\n'), true)
  assert.equal(
    matchesTemplateTwin(repo, 'a.txt', Buffer.from('hello twin\n')),
    true,
  )
  assert.equal(
    matchesTemplateTwin(repo, 'a.txt', 'hello twin\n', '100755'),
    false,
  )
  assert.equal(
    matchesTemplateTwin(repo, 'run.sh', '#!/bin/sh\necho ok\n', '100755'),
    true,
  )
  assert.equal(matchesTemplateTwin(repo, 'missing.txt', 'x'), false)
})

test('matchesMergeParentIndex handles non-merge, invalid MERGE_HEAD, unstaged files, non-commit parent, and matching/mismatching merge parents', t => {
  const nonGit = makeTempDir(t)
  assert.equal(matchesMergeParentIndex(nonGit, 'a.txt'), false)

  const repo = makeTempDir(t)
  runGit(repo, ['init'])
  writeRepoFile(repo, 'a.txt', 'base\n')
  runGit(repo, ['add', 'a.txt'])
  runGit(repo, ['commit', '--no-gpg-sign', '-m', 'base'])
  const baseCommit = runGit(repo, ['rev-parse', 'HEAD']).trim()
  const blobOid = runGit(repo, ['rev-parse', 'HEAD:a.txt']).trim()

  // No MERGE_HEAD
  assert.equal(matchesMergeParentIndex(repo, 'a.txt'), false)

  // Invalid MERGE_HEAD content
  const mergeHeadPath = path.join(repo, '.git', 'MERGE_HEAD')
  writeFileSync(mergeHeadPath, 'not-a-sha\n', 'utf8')
  assert.equal(matchesMergeParentIndex(repo, 'a.txt'), false)

  // Valid SHA format, but file is not staged at stage 0
  writeFileSync(mergeHeadPath, `${baseCommit}\n`, 'utf8')
  assert.equal(matchesMergeParentIndex(repo, 'unstaged.txt'), false)

  // Parent SHA points to a blob rather than a commit
  writeFileSync(mergeHeadPath, `${blobOid}\n`, 'utf8')
  assert.equal(matchesMergeParentIndex(repo, 'a.txt'), false)

  // Parent commit matches staged entry
  writeFileSync(mergeHeadPath, `${baseCommit}\n`, 'utf8')
  assert.equal(matchesMergeParentIndex(repo, 'a.txt'), true)

  // Staged file differs from merge parent
  writeRepoFile(repo, 'a.txt', 'diverged\n')
  runGit(repo, ['add', 'a.txt'])
  assert.equal(matchesMergeParentIndex(repo, 'a.txt'), false)
})

test('scanCanonicalForkPaths detects forks and honors exemptions, vowen blocks, template twins, and bundle proof', t => {
  // Repo with no .gitattributes returns empty findings.
  const noAttrs = makeTempDir(t)
  assert.deepEqual(scanCanonicalForkPaths(['a.txt'], noAttrs), [])

  const repo = makeTempDir(t)
  runGit(repo, ['init'])
  runGit(repo, [
    'remote',
    'add',
    'origin',
    'https://github.com/example-org/abitious.git',
  ])

  writeRepoFile(
    repo,
    '.gitattributes',
    [
      '*.gen linguist-generated=true',
      '.github linguist-generated=true',
      'hybrid.md linguist-generated=true',
      'twin.txt linguist-generated=true',
      'bundle.txt linguist-generated=true',
      'forked.txt linguist-generated=true',
    ].join('\n') + '\n',
  )
  writeRepoFile(
    repo,
    'hybrid.md',
    ['<!-- <vowen> -->', 'canonical line', '<!-- </vowen> -->', 'repo v1'].join(
      '\n',
    ) + '\n',
  )
  writeRepoFile(repo, 'forked.txt', 'original\n')
  runGit(repo, ['add', '.gitattributes', 'hybrid.md', 'forked.txt'])
  runGit(repo, ['commit', '--no-gpg-sign', '-m', 'init'])

  // 1. template/ path, per-repo marker, operator-local, and non-canonical files are skipped.
  // 2. hybrid.md keeps identical <vowen> block while editing outside -> allowed.
  writeRepoFile(
    repo,
    'hybrid.md',
    ['<!-- <vowen> -->', 'canonical line', '<!-- </vowen> -->', 'repo v2'].join(
      '\n',
    ) + '\n',
  )
  // 3. twin.txt matches template twin -> allowed.
  writeRepoFile(repo, 'template/base/universal/twin.txt', 'twin bytes\n')
  writeRepoFile(repo, 'twin.txt', 'twin bytes\n')

  // 4. bundle.txt matches bundle proof -> allowed via canonicalMemberCopyMatches -> canonicalBundleCopyMatches.
  const bundleContent = 'bundle bytes\n'
  writeRepoFile(repo, 'bundle.txt', bundleContent)
  const sha = 'f'.repeat(40)
  const digest = crypto.hash('sha256', Buffer.from(bundleContent), 'hex')
  writeRepoFile(
    repo,
    '.cache/vowen/vowen/bundle-applied',
    `vowen-pack-${sha}\n`,
  )
  writeRepoFile(
    repo,
    '.vowen/scripts/pack/canonical-proof.mts',
    `console.log(JSON.stringify({ templateSha: '${sha}', files: { 'bundle.txt': '${digest}' } }))\n`,
  )

  // 5. .github/ci.yml and forked.txt diverge without exemption -> flagged.
  writeRepoFile(repo, '.github/ci.yml', 'forked ci\n')
  writeRepoFile(repo, 'forked.txt', 'forked content\n')

  runGit(repo, [
    'add',
    'hybrid.md',
    'twin.txt',
    'bundle.txt',
    '.github/ci.yml',
    'forked.txt',
  ])

  const findings = scanCanonicalForkPaths(
    [
      'template',
      'template/base/universal/twin.txt',
      '.config/repo/vowen.json',
      '.claude/settings.local.json',
      'notes.md',
      'hybrid.md',
      'twin.txt',
      'bundle.txt',
      '.github/ci.yml',
      'forked.txt',
    ],
    repo,
  )
  assert.deepEqual(findings, [
    { file: '.github/ci.yml' },
    { file: 'forked.txt' },
  ])

  // Verify merge-parent exemption inside scanCanonicalForkPaths as well.
  const headCommit = runGit(repo, ['rev-parse', 'HEAD']).trim()
  writeFileSync(
    path.join(repo, '.git', 'MERGE_HEAD'),
    `${headCommit}\n`,
    'utf8',
  )
  writeRepoFile(repo, 'forked.txt', 'original\n')
  runGit(repo, ['add', 'forked.txt'])
  assert.deepEqual(scanCanonicalForkPaths(['forked.txt'], repo), [])
})
