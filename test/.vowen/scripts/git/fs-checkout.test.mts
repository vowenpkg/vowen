import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  getActiveGitDispatchCache,
  hasSequencerMarkerFs,
  invalidateGitDispatchCache,
  readLocalDefaultBranchFs,
  readOriginHeadBranch,
  readRemoteDefaultBranchFs,
  refExistsInGitCommonDir,
  resolveGitCheckoutFs,
  withGitDispatchCache,
} from '../../../../.vowen/scripts/git/fs-checkout.mts'

function runGit(cwd: string, args: readonly string[]): void {
  const result = spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_AUTHOR_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
    },
  })
  assert.equal(
    result.status,
    0,
    `git ${args.join(' ')} failed: ${result.stderr}`,
  )
}

function createRepo(t: test.TestContext, branch = 'main'): string {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-fs-checkout-')),
  )
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  runGit(dir, ['init', '-b', branch])
  writeFileSync(path.join(dir, 'README.md'), 'hello\n', 'utf8')
  runGit(dir, ['add', 'README.md'])
  runGit(dir, ['commit', '-m', 'init'])
  return dir
}

test('resolveGitCheckoutFs handles primary, subdir, linked worktree, detached HEAD, bare, core.worktree, and malformed .git', t => {
  const missing = path.join(os.tmpdir(), 'vowen-fs-checkout-nonexistent-xyz')
  assert.equal(resolveGitCheckoutFs(missing), undefined)

  const plainDir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-fs-plain-')),
  )
  t.after(() => rmSync(plainDir, { recursive: true, force: true }))
  assert.equal(resolveGitCheckoutFs(plainDir), undefined)

  // Bare repo inside a parent directory (and nested inside a non-bare repo)
  const repo = createRepo(t, 'main')
  const subDir = path.join(repo, 'nested', 'dir')
  mkdirSync(subDir, { recursive: true })
  const fromSub = resolveGitCheckoutFs(subDir)
  assert.ok(fromSub)
  assert.equal(fromSub.root, repo)
  assert.equal(fromSub.gitDirectory, path.join(repo, '.git'))
  assert.equal(fromSub.commonDirectory, path.join(repo, '.git'))
  assert.equal(fromSub.branch, 'main')
  assert.equal(fromSub.detached, false)
  assert.equal(fromSub.headSha, undefined)

  // Bare repo nested inside a real repo stops at bare directory
  const nestedBare = path.join(repo, 'nested-bare')
  mkdirSync(nestedBare, { recursive: true })
  runGit(nestedBare, ['init', '--bare'])
  assert.equal(resolveGitCheckoutFs(nestedBare), undefined)

  // Directory with HEAD and config where bare = false (not bare) continues walking up
  const fakeHeadDir = path.join(repo, 'not-bare')
  mkdirSync(fakeHeadDir, { recursive: true })
  writeFileSync(path.join(fakeHeadDir, 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(path.join(fakeHeadDir, 'config'), '[core]\n\tbare = false\n')
  assert.equal(resolveGitCheckoutFs(fakeHeadDir)?.root, repo)

  // Directory with HEAD + unreadable/directory config does not crash
  const dirConfigDir = path.join(repo, 'dir-config')
  mkdirSync(path.join(dirConfigDir, 'config'), { recursive: true })
  writeFileSync(path.join(dirConfigDir, 'HEAD'), 'ref: refs/heads/main\n')
  assert.equal(resolveGitCheckoutFs(dirConfigDir)?.root, repo)

  // Linked worktree + config.worktree + sequencer markers
  const wtParent = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-fs-wt-')),
  )
  t.after(() => rmSync(wtParent, { recursive: true, force: true }))
  const wtPath = path.join(wtParent, 'wt')
  runGit(repo, ['worktree', 'add', '-b', 'feat/x', wtPath])
  const wtInfo = resolveGitCheckoutFs(wtPath)
  assert.ok(wtInfo)
  assert.equal(wtInfo.root, wtPath)
  assert.notEqual(wtInfo.gitDirectory, wtInfo.commonDirectory)
  assert.equal(wtInfo.commonDirectory, path.join(repo, '.git'))
  assert.equal(wtInfo.branch, 'feat/x')
  assert.equal(wtInfo.detached, false)

  // Sequencer markers
  assert.equal(hasSequencerMarkerFs(wtInfo.gitDirectory), false)
  writeFileSync(path.join(wtInfo.gitDirectory, 'CHERRY_PICK_HEAD'), 'abc\n')
  assert.equal(hasSequencerMarkerFs(wtInfo.gitDirectory), true)
  rmSync(path.join(wtInfo.gitDirectory, 'CHERRY_PICK_HEAD'))
  assert.equal(hasSequencerMarkerFs(wtInfo.gitDirectory), false)

  // Detached HEAD
  runGit(wtPath, ['checkout', '--detach', 'HEAD'])
  const detachedInfo = resolveGitCheckoutFs(wtPath)
  assert.ok(detachedInfo)
  assert.equal(detachedInfo.detached, true)
  assert.equal(detachedInfo.branch, undefined)
  assert.match(detachedInfo.headSha ?? '', /^[0-9a-f]{40}$/u)

  // Non-branch symbolic ref HEAD, empty HEAD, and missing HEAD
  writeFileSync(path.join(wtInfo.gitDirectory, 'HEAD'), 'ref: refs/tags/v1\n')
  const tagHead = resolveGitCheckoutFs(wtPath)
  assert.equal(tagHead?.branch, undefined)
  assert.equal(tagHead?.detached, false)
  writeFileSync(path.join(wtInfo.gitDirectory, 'HEAD'), '   \n')
  const emptyHead = resolveGitCheckoutFs(wtPath)
  assert.equal(emptyHead?.branch, undefined)
  assert.equal(emptyHead?.detached, false)
  rmSync(path.join(wtInfo.gitDirectory, 'HEAD'))
  assert.equal(resolveGitCheckoutFs(wtPath), undefined)
  writeFileSync(
    path.join(wtInfo.gitDirectory, 'HEAD'),
    'ref: refs/heads/feat/x\n',
  )

  // Inside .git directory itself returns undefined (matches `git rev-parse --show-toplevel`)
  assert.equal(resolveGitCheckoutFs(path.join(repo, '.git')), undefined)
  assert.equal(resolveGitCheckoutFs(path.join(repo, '.git', 'refs')), undefined)

  // Standalone empty .git directory returns undefined; nested empty .git walks up to enclosing repo
  const standaloneFake = path.join(plainDir, 'empty-dotgit')
  mkdirSync(path.join(standaloneFake, '.git'), { recursive: true })
  assert.equal(resolveGitCheckoutFs(standaloneFake), undefined)
  const nestedFake = path.join(repo, 'nested-empty-dotgit')
  mkdirSync(path.join(nestedFake, '.git'), { recursive: true })
  assert.equal(resolveGitCheckoutFs(nestedFake)?.root, repo)

  // Bare repo + linked worktree resolves the linked worktree (ignoring common config core.bare = true)
  const bareRepo = path.join(wtParent, 'bare.git')
  runGit(wtParent, ['clone', '--bare', repo, bareRepo])
  const bareWt = path.join(wtParent, 'bare-wt')
  runGit(bareRepo, ['worktree', 'add', '-b', 'from-bare', bareWt])
  const bareWtInfo = resolveGitCheckoutFs(bareWt)
  assert.ok(bareWtInfo)
  assert.equal(bareWtInfo.root, bareWt)
  assert.equal(bareWtInfo.commonDirectory, bareRepo)
  assert.equal(bareWtInfo.branch, 'from-bare')

  // config.worktree with quoted '#' / escapes, trailing section comments, and git booleans
  const hashWtTarget = path.join(wtParent, 'custom#wt')
  mkdirSync(hashWtTarget, { recursive: true })
  writeFileSync(
    path.join(wtInfo.gitDirectory, 'config.worktree'),
    `# comment\n; semi\n[other]\n  worktree = ignored\n[core] # inline section comment\n  noequals\n  worktree = "${hashWtTarget.replaceAll('\\', '\\\\')}" # inline\n`,
  )
  assert.equal(resolveGitCheckoutFs(wtPath)?.root, hashWtTarget)

  // Escape sequences (\n, \t, \") and subsection headers [core "sub"]
  writeFileSync(
    path.join(wtInfo.gitDirectory, 'config.worktree'),
    '[core]\n  bare = yes\n[core "sub"]\n  bare = false\n',
  )
  assert.equal(resolveGitCheckoutFs(wtPath), undefined)

  // Primary repo with core.worktree applies to primary but NOT to its linked worktrees
  const primaryCustomWt = path.join(wtParent, 'primary-custom#wt')
  mkdirSync(primaryCustomWt, { recursive: true })
  const customPrimaryRepo = createRepo(t, 'main')
  runGit(customPrimaryRepo, ['config', 'core.worktree', primaryCustomWt])
  assert.equal(resolveGitCheckoutFs(customPrimaryRepo)?.root, primaryCustomWt)
  const linkedFromCustom = path.join(wtParent, 'linked-from-custom')
  runGit(customPrimaryRepo, [
    'worktree',
    'add',
    '-b',
    'linked-custom',
    linkedFromCustom,
  ])
  assert.equal(resolveGitCheckoutFs(linkedFromCustom)?.root, linkedFromCustom)

  // Quoted escapes in parseGitConfigValue (\n / \t / \") + unquoted value with spaces
  writeFileSync(
    path.join(wtInfo.gitDirectory, 'config.worktree'),
    '[core]\n  worktree = "a\\nb\\tc\\"d"\n',
  )
  assert.equal(resolveGitCheckoutFs(wtPath), undefined)

  writeFileSync(
    path.join(wtInfo.gitDirectory, 'config.worktree'),
    '[core]\n  worktree = /nonexistent/worktree path ; trailing\n',
  )
  assert.equal(resolveGitCheckoutFs(wtPath), undefined)

  writeFileSync(
    path.join(wtInfo.gitDirectory, 'config.worktree'),
    '[core]\n  bare = true\n',
  )
  assert.equal(resolveGitCheckoutFs(wtPath), undefined)

  // GIT_DIR and GIT_WORK_TREE env overrides
  const prevGitDir = process.env['GIT_DIR']
  const prevGitWorkTree = process.env['GIT_WORK_TREE']
  t.after(() => {
    if (prevGitDir === undefined) delete process.env['GIT_DIR']
    else process.env['GIT_DIR'] = prevGitDir
    if (prevGitWorkTree === undefined) delete process.env['GIT_WORK_TREE']
    else process.env['GIT_WORK_TREE'] = prevGitWorkTree
  })
  process.env['GIT_DIR'] = path.join(repo, '.git')
  process.env['GIT_WORK_TREE'] = repo
  assert.equal(resolveGitCheckoutFs(plainDir)?.root, repo)
  delete process.env['GIT_WORK_TREE']
  assert.equal(resolveGitCheckoutFs(plainDir)?.root, plainDir)
  process.env['GIT_DIR'] = bareRepo
  assert.equal(resolveGitCheckoutFs(plainDir), undefined)
  process.env['GIT_DIR'] = path.join(customPrimaryRepo, '.git')
  assert.equal(resolveGitCheckoutFs(plainDir)?.root, primaryCustomWt)
  process.env['GIT_DIR'] = path.join(wtInfo.gitDirectory)
  assert.equal(resolveGitCheckoutFs(plainDir), undefined)
  writeFileSync(
    path.join(wtInfo.gitDirectory, 'config.worktree'),
    '[core]\n  worktree = /nonexistent/env-core-wt\n',
  )
  assert.equal(resolveGitCheckoutFs(plainDir), undefined)
  process.env['GIT_WORK_TREE'] = '/nonexistent/worktree-env'
  assert.equal(resolveGitCheckoutFs(plainDir), undefined)
  delete process.env['GIT_WORK_TREE']
  process.env['GIT_DIR'] = '/nonexistent/git-dir-env'
  assert.equal(resolveGitCheckoutFs(plainDir), undefined)
  process.env['GIT_DIR'] = path.join(standaloneFake, '.git')
  assert.equal(resolveGitCheckoutFs(plainDir), undefined)
  delete process.env['GIT_DIR']

  // Submodule-style gitfile without commondir
  const submodDir = path.join(plainDir, 'submod')
  const submodGitDir = path.join(plainDir, 'submod-gitdir')
  mkdirSync(submodDir, { recursive: true })
  mkdirSync(submodGitDir, { recursive: true })
  writeFileSync(path.join(submodGitDir, 'HEAD'), 'ref: refs/heads/dev\n')
  writeFileSync(path.join(submodDir, '.git'), `gitdir: ${submodGitDir}\n`)
  const submodInfo = resolveGitCheckoutFs(submodDir)
  assert.ok(submodInfo)
  assert.equal(submodInfo.gitDirectory, submodGitDir)
  assert.equal(submodInfo.commonDirectory, submodGitDir)
  assert.equal(submodInfo.branch, 'dev')

  // Malformed .git file (missing gitdir:) & pointing to nonexistent path
  const badGitFileDir = path.join(plainDir, 'bad-gitfile')
  mkdirSync(badGitFileDir, { recursive: true })
  writeFileSync(path.join(badGitFileDir, '.git'), 'not-a-gitdir\n')
  assert.equal(resolveGitCheckoutFs(badGitFileDir), undefined)

  writeFileSync(path.join(badGitFileDir, '.git'), 'gitdir: ./does-not-exist\n')
  assert.equal(resolveGitCheckoutFs(badGitFileDir), undefined)
})

test('refExistsInGitCommonDir, readOriginHeadBranch, and default-branch helpers handle loose refs, packed-refs, and fallbacks', async t => {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-fs-refs-')),
  )
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, 'refs', 'heads'), { recursive: true })
  mkdirSync(path.join(dir, 'refs', 'remotes', 'origin'), { recursive: true })

  // Empty: local is undefined, remote falls back to 'main'
  assert.equal(readOriginHeadBranch(dir), undefined)
  assert.equal(readLocalDefaultBranchFs(dir), undefined)
  assert.equal(readRemoteDefaultBranchFs(dir), 'main')

  // packed-refs with comments, peeled lines, and refs
  writeFileSync(
    path.join(dir, 'packed-refs'),
    [
      '# pack-refs with: peeled fully-peeled sorted',
      '0123456789abcdef0123456789abcdef01234567 refs/heads/master',
      '^0123456789abcdef0123456789abcdef01234567',
      '0123456789abcdef0123456789abcdef01234567 refs/remotes/origin/master',
      '',
    ].join('\n'),
  )
  assert.equal(refExistsInGitCommonDir(dir, 'refs/heads/master'), true)
  assert.equal(refExistsInGitCommonDir(dir, 'refs/heads/missing'), false)
  assert.equal(readLocalDefaultBranchFs(dir), 'master')
  assert.equal(readRemoteDefaultBranchFs(dir), 'master')

  // Directory shadowing a ref name (e.g. refs/heads/topic/sub exists -> refs/heads/topic is a dir)
  mkdirSync(path.join(dir, 'refs', 'heads', 'topic'), { recursive: true })
  writeFileSync(path.join(dir, 'refs', 'heads', 'topic', 'sub'), 'abc\n')
  assert.equal(refExistsInGitCommonDir(dir, 'refs/heads/topic'), false)
  assert.equal(refExistsInGitCommonDir(dir, 'refs/heads/topic/sub'), true)

  // Loose main beats packed master
  writeFileSync(path.join(dir, 'refs', 'heads', 'main'), 'abc\n')
  writeFileSync(path.join(dir, 'refs', 'remotes', 'origin', 'main'), 'abc\n')
  assert.equal(readLocalDefaultBranchFs(dir), 'main')
  assert.equal(readRemoteDefaultBranchFs(dir), 'main')

  // Non-origin symbolic ref in origin/HEAD is ignored; valid origin/HEAD wins
  writeFileSync(
    path.join(dir, 'refs', 'remotes', 'origin', 'HEAD'),
    'ref: refs/heads/other\n',
  )
  assert.equal(readOriginHeadBranch(dir), undefined)

  writeFileSync(
    path.join(dir, 'refs', 'remotes', 'origin', 'HEAD'),
    'ref: refs/remotes/origin/trunk\n',
  )
  assert.equal(readOriginHeadBranch(dir), 'trunk')
  assert.equal(readLocalDefaultBranchFs(dir), 'trunk')
  assert.equal(readRemoteDefaultBranchFs(dir), 'trunk')

  // Dispatch cache lifecycle, nesting, memoization, and invalidation
  invalidateGitDispatchCache()
  assert.equal(getActiveGitDispatchCache(), undefined)
  await withGitDispatchCache(async () => {
    const outer = getActiveGitDispatchCache()
    assert.ok(outer)
    await withGitDispatchCache(() => {
      assert.equal(getActiveGitDispatchCache(), outer)
    })
    const repo = createRepo(t, 'main')
    const first = resolveGitCheckoutFs(repo)
    const second = resolveGitCheckoutFs(repo)
    assert.equal(first, second)
    assert.equal(refExistsInGitCommonDir(dir, 'refs/heads/missing'), false)
    assert.equal(refExistsInGitCommonDir(dir, 'refs/heads/missing'), false)
    invalidateGitDispatchCache()
    assert.equal(outer.checkouts.size, 0)
    assert.equal(outer.packedRefs.size, 0)
  })
  assert.equal(getActiveGitDispatchCache(), undefined)
})
