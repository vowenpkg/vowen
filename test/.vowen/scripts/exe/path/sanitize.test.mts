import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  isTrustedTarget,
  probePathEntries,
  resolveSanitizedExecutable,
} from '../../../../../.vowen/scripts/exe/path/sanitize.mts'

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sanitize-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return realpathSync(dir)
}

function createExecutable(dir: string, name: string): string {
  mkdirSync(dir, { recursive: true })
  const filePath = path.join(dir, name)
  writeFileSync(filePath, '#!/bin/sh\nexit 0\n', 'utf8')
  chmodSync(filePath, 0o755)
  return filePath
}

test('isTrustedTarget checks untrustedRoot, symlinks, and missing targets', t => {
  const dir = createTempDir(t)
  const untrustedRoot = path.join(dir, 'repo')
  const outsideDir = path.join(dir, 'outside')
  const insideBin = createExecutable(path.join(untrustedRoot, 'bin'), 'inside')
  const outsideBin = createExecutable(outsideDir, 'outside')
  const escapeSymlink = path.join(outsideDir, 'link-into-repo')
  symlinkSync(insideBin, escapeSymlink)

  assert.equal(isTrustedTarget(insideBin, undefined), true)
  assert.equal(isTrustedTarget(insideBin, untrustedRoot), false)
  assert.equal(isTrustedTarget(escapeSymlink, untrustedRoot), false)
  assert.equal(isTrustedTarget(outsideBin, untrustedRoot), true)
  assert.equal(
    isTrustedTarget(path.join(untrustedRoot, 'nonexistent'), untrustedRoot),
    true,
  )
})

test('probePathEntries handles hits, dirname mismatches, broken symlinks, poisoned entries, and pathExt', t => {
  const dir = createTempDir(t)
  const untrustedRoot = path.join(dir, 'untrusted')
  const poisonedDir = path.join(dir, 'poisoned')
  const cleanDir = path.join(dir, 'clean')
  const otherDir = path.join(dir, 'other')

  const untrustedBin = createExecutable(untrustedRoot, 'tool')
  mkdirSync(poisonedDir, { recursive: true })
  symlinkSync(untrustedBin, path.join(poisonedDir, 'tool'))
  const cleanTool = createExecutable(cleanDir, 'tool')
  const otherTool = createExecutable(otherDir, 'other-tool')

  const brokenSymlink = path.join(cleanDir, 'broken-tool')
  symlinkSync(path.join(dir, 'missing-target'), brokenSymlink)

  const poisoned = new Set<string>()
  const hit = probePathEntries(
    'tool',
    [poisonedDir, cleanDir],
    untrustedRoot,
    poisoned,
    '.exe',
  )
  assert.equal(hit, cleanTool)
  assert.deepEqual([...poisoned], [poisonedDir])

  // String hit from whichSync when command is a path whose dirname differs from entry.
  assert.equal(
    probePathEntries(
      otherTool,
      [cleanDir],
      untrustedRoot,
      new Set(),
      undefined,
    ),
    undefined,
  )

  // String hit matching entry dirname whose realpathSync fails (broken symlink).
  assert.equal(
    probePathEntries(
      brokenSymlink,
      [cleanDir],
      untrustedRoot,
      new Set(),
      undefined,
    ),
    undefined,
  )
})

test('resolveSanitizedExecutable strips unsafe PATH entries and resolves trusted executable', t => {
  const dir = createTempDir(t)
  const untrustedRoot = path.join(dir, 'repo')
  const trustedDir = path.join(dir, 'trusted-bin')
  const untrustedBinDir = path.join(untrustedRoot, 'bin')
  const shadowBinDir = path.join(dir, 'external', 'node_modules', '.bin')
  const missingDir = path.join(dir, 'does-not-exist')

  const trustedTool = createExecutable(trustedDir, 'my-cli')
  createExecutable(untrustedBinDir, 'my-cli')
  createExecutable(shadowBinDir, 'my-cli')

  const rawPath = [
    '',
    '.',
    'relative/bin',
    `"${untrustedBinDir}"`,
    shadowBinDir,
    missingDir,
    `"${trustedDir}"`,
  ].join(path.delimiter)

  const result = resolveSanitizedExecutable('my-cli', {
    env: {
      FOO: 'bar',
      Path: rawPath,
      path: '/ignored-duplicate',
    },
    untrustedRoot,
  })

  assert.equal(result.binPath, trustedTool)
  assert.equal(result.trusted, true)
  assert.equal(result.searchPath, trustedDir)
  assert.equal(result.env.Path, trustedDir)
  assert.equal(result.env.PATH, undefined)
  assert.equal(result.env.path, undefined)
  assert.equal(result.env.FOO, 'bar')
  assert.deepEqual(result.unsafeEntries, [
    '',
    '.',
    'relative/bin',
    `"${untrustedBinDir}"`,
    shadowBinDir,
    missingDir,
  ])
})

test('resolveSanitizedExecutable handles missing PATH key and default options', () => {
  const result = resolveSanitizedExecutable(
    'definitely-nonexistent-vowen-cmd',
    {
      env: { ONLY_VAR: '1' },
    },
  )
  assert.equal(result.binPath, undefined)
  assert.equal(result.trusted, false)
  assert.equal(result.searchPath, '')
  assert.equal(result.env.PATH, '')
  assert.deepEqual(result.unsafeEntries, [''])

  const defaultResult = resolveSanitizedExecutable(
    'definitely-nonexistent-vowen-cmd',
  )
  assert.equal(defaultResult.binPath, undefined)
  assert.equal(defaultResult.trusted, false)
})

test('resolveSanitizedExecutable handles direct path commands and scoped names', t => {
  const dir = createTempDir(t)
  const untrustedRoot = path.join(dir, 'repo')
  const outsideDir = path.join(dir, 'outside')
  const untrustedCmd = createExecutable(untrustedRoot, 'local-tool')
  const trustedCmd = createExecutable(outsideDir, 'safe-tool')

  const untrustedDirect = resolveSanitizedExecutable(untrustedCmd, {
    env: { PATH: outsideDir },
    untrustedRoot,
  })
  assert.equal(untrustedDirect.binPath, untrustedCmd)
  assert.equal(untrustedDirect.trusted, false)

  const trustedDirect = resolveSanitizedExecutable(trustedCmd, {
    env: { PATH: outsideDir },
    untrustedRoot,
  })
  assert.equal(trustedDirect.binPath, trustedCmd)
  assert.equal(trustedDirect.trusted, true)

  const dotResult = resolveSanitizedExecutable('.', {
    env: { PATH: outsideDir },
    untrustedRoot,
  })
  assert.equal(dotResult.binPath, path.resolve('.'))

  const dotDotResult = resolveSanitizedExecutable('..', {
    env: { PATH: outsideDir },
    untrustedRoot,
  })
  assert.equal(dotDotResult.binPath, path.resolve('..'))

  const scopedResult = resolveSanitizedExecutable('@scope/pkg', {
    env: { PATH: outsideDir },
    untrustedRoot,
  })
  assert.equal(scopedResult.binPath, undefined)
  assert.equal(scopedResult.trusted, false)
})

test('resolveSanitizedExecutable removes poisoned trusted dir from searchPath and unsafeEntries', t => {
  const dir = createTempDir(t)
  const untrustedRoot = path.join(dir, 'repo')
  const poisonedDir = path.join(dir, 'trusted-with-poison-link')
  const backupTrustedDir = path.join(dir, 'backup-trusted')

  const evilTarget = createExecutable(untrustedRoot, 'cmd')
  mkdirSync(poisonedDir, { recursive: true })
  symlinkSync(evilTarget, path.join(poisonedDir, 'cmd'))
  const safeTarget = createExecutable(backupTrustedDir, 'cmd')

  const result = resolveSanitizedExecutable('cmd', {
    env: { PATH: [poisonedDir, backupTrustedDir].join(path.delimiter) },
    untrustedRoot,
  })

  assert.equal(result.binPath, safeTarget)
  assert.equal(result.trusted, true)
  assert.equal(result.searchPath, backupTrustedDir)
  assert.deepEqual(result.unsafeEntries, [poisonedDir])
})

test('resolveSanitizedExecutable respects excludeShadowBins and untrustedFallback modes', t => {
  const dir = createTempDir(t)
  const untrustedRoot = path.join(dir, 'repo')
  const shadowBinDir = path.join(dir, 'proj', 'node_modules', '.bin')
  const symlinkToShadow = path.join(dir, 'alias-bin')
  const untrustedDir = path.join(untrustedRoot, 'bin')
  const emptyTrustedDir = path.join(dir, 'empty-trusted')

  mkdirSync(emptyTrustedDir, { recursive: true })
  const shadowCmd = createExecutable(shadowBinDir, 'shadow-only')
  symlinkSync(shadowBinDir, symlinkToShadow)
  const repoCmd = createExecutable(untrustedDir, 'repo-only')

  const searchPath = [emptyTrustedDir, symlinkToShadow, untrustedDir].join(
    path.delimiter,
  )

  // Default: excludeShadowBins = true, untrustedFallback = 'none'
  const strict = resolveSanitizedExecutable('shadow-only', {
    env: { PATH: searchPath },
    untrustedRoot,
  })
  assert.equal(strict.binPath, undefined)
  assert.equal(strict.trusted, false)

  // excludeShadowBins: false allows shadow bin outside untrustedRoot as trusted
  const allowShadow = resolveSanitizedExecutable('shadow-only', {
    env: { PATH: searchPath },
    excludeShadowBins: false,
    untrustedRoot,
  })
  assert.equal(allowShadow.binPath, path.join(symlinkToShadow, 'shadow-only'))
  assert.equal(allowShadow.trusted, true)

  // untrustedFallback: 'shadowBins' finds shadow bin (via symlink realpath) with trusted: false
  const fallbackShadow = resolveSanitizedExecutable('shadow-only', {
    env: { PATH: searchPath },
    untrustedFallback: 'shadowBins',
    untrustedRoot,
  })
  assert.equal(
    fallbackShadow.binPath,
    path.join(symlinkToShadow, 'shadow-only'),
  )
  assert.equal(fallbackShadow.trusted, false)

  // untrustedFallback: 'shadowBins' does not pick non-shadow untrusted bins
  const fallbackShadowMiss = resolveSanitizedExecutable('repo-only', {
    env: { PATH: searchPath },
    untrustedFallback: 'shadowBins',
    untrustedRoot,
  })
  assert.equal(fallbackShadowMiss.binPath, undefined)
  assert.equal(fallbackShadowMiss.trusted, false)

  // untrustedFallback: 'all' picks untrusted repo bin with trusted: false
  const fallbackAll = resolveSanitizedExecutable('repo-only', {
    env: { PATH: searchPath },
    untrustedFallback: 'all',
    untrustedRoot,
  })
  assert.equal(fallbackAll.binPath, repoCmd)
  assert.equal(fallbackAll.trusted, false)
  assert.equal(shadowCmd.endsWith('shadow-only'), true)
})

test('resolveSanitizedExecutable widens untrustedRoot with useOutermostGitRoot and handles root or missing untrustedRoot', t => {
  const dir = createTempDir(t)
  const outerRepo = path.join(dir, 'outer-repo')
  const nestedPkg = path.join(outerRepo, 'packages', 'sub')
  const siblingBinDir = path.join(outerRepo, 'tools')
  const outerGitFile = path.join(outerRepo, '.git')

  mkdirSync(nestedPkg, { recursive: true })
  mkdirSync(path.join(nestedPkg, '.git'), { recursive: true })
  writeFileSync(outerGitFile, 'gitdir: ../.git/worktrees/outer\n', 'utf8')
  createExecutable(siblingBinDir, 'repo-tool')

  // Without useOutermostGitRoot, siblingBinDir is outside nestedPkg
  const narrow = resolveSanitizedExecutable('repo-tool', {
    env: { PATH: siblingBinDir },
    untrustedRoot: nestedPkg,
    useOutermostGitRoot: false,
  })
  assert.equal(narrow.trusted, true)
  assert.equal(narrow.searchPath, siblingBinDir)

  // With useOutermostGitRoot, outerRepo (.git file) widens untrustedRoot
  const widened = resolveSanitizedExecutable('repo-tool', {
    env: { PATH: siblingBinDir },
    untrustedRoot: nestedPkg,
    useOutermostGitRoot: true,
  })
  assert.equal(widened.trusted, false)
  assert.equal(widened.binPath, undefined)
  assert.equal(widened.searchPath, '')
  assert.deepEqual(widened.unsafeEntries, [siblingBinDir])

  // Missing untrustedRoot -> undefined -> entries remain trusted
  const missingRoot = resolveSanitizedExecutable('repo-tool', {
    env: { PATH: siblingBinDir },
    untrustedRoot: path.join(dir, 'does-not-exist'),
  })
  assert.equal(missingRoot.trusted, true)
  assert.equal(missingRoot.searchPath, siblingBinDir)

  // Filesystem root '/' -> undefined -> entries remain trusted
  const fsRoot = resolveSanitizedExecutable('repo-tool', {
    env: { PATH: siblingBinDir },
    untrustedRoot: path.parse(dir).root,
  })
  assert.equal(fsRoot.trusted, true)
  assert.equal(fsRoot.searchPath, siblingBinDir)
})
