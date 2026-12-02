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
import test from 'node:test'

import {
  findSwiftTargetDirs,
  isAgentWorktreePath,
  SKIP_DIRS,
} from '../../../../.vowen/scripts/eco/swift-targets.mts'
import { normalizePath } from '../../../../.vowen/scripts/paths/normalize.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'swift-targets-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('SKIP_DIRS includes expected vendored, build, and cache directories', () => {
  for (const name of [
    '.build',
    '.git',
    'build',
    'coverage',
    'deps',
    'DerivedData',
    'external',
    'fixtures',
    'node_modules',
    'target',
    'third_party',
    'upstream',
    'vendor',
  ]) {
    assert.equal(SKIP_DIRS.has(name), true, `missing SKIP_DIRS entry: ${name}`)
  }
})

test('isAgentWorktreePath matches exact or trailing .claude/worktrees only', () => {
  assert.equal(isAgentWorktreePath('.claude/worktrees'), true)
  assert.equal(isAgentWorktreePath('/repo/.claude/worktrees'), true)
  assert.equal(isAgentWorktreePath('C:\\repo\\.claude\\worktrees'), true)

  assert.equal(isAgentWorktreePath('/repo/worktrees'), false)
  assert.equal(isAgentWorktreePath('/repo/.claude/worktrees/session-1'), false)
  assert.equal(isAgentWorktreePath('/repo/not.claude/worktrees'), false)
})

test('findSwiftTargetDirs discovers Package.swift, .xcodeproj, and .xcworkspace targets sorted and deduplicated', t => {
  const root = makeTempDir(t)

  const pkgDir = path.join(root, 'z-package')
  const appDir = path.join(root, 'a-app')
  const wsDir = path.join(root, 'm-workspace')
  const nestedPkgDir = path.join(appDir, 'SubPackage')

  mkdirSync(pkgDir, { recursive: true })
  mkdirSync(path.join(appDir, 'App.xcodeproj'), { recursive: true })
  mkdirSync(path.join(wsDir, 'App.xcworkspace'), { recursive: true })
  mkdirSync(nestedPkgDir, { recursive: true })

  // Multiple markers in the same directory should still yield one entry.
  writeFileSync(path.join(pkgDir, 'Package.swift'), '// swift\n')
  mkdirSync(path.join(pkgDir, 'Extra.xcodeproj'), { recursive: true })
  writeFileSync(path.join(nestedPkgDir, 'Package.swift'), '// nested\n')
  writeFileSync(path.join(appDir, 'README.md'), 'ignore file\n')

  // Nested Package.swift inside a matched bundle must not be descended into.
  writeFileSync(
    path.join(appDir, 'App.xcodeproj', 'Package.swift'),
    '// inside bundle\n',
  )
  writeFileSync(
    path.join(wsDir, 'App.xcworkspace', 'Package.swift'),
    '// inside workspace\n',
  )

  const expected = [
    normalizePath(appDir),
    normalizePath(nestedPkgDir),
    normalizePath(wsDir),
    normalizePath(pkgDir),
  ].toSorted()

  assert.deepEqual(findSwiftTargetDirs(root), expected)
})

test('findSwiftTargetDirs skips SKIP_DIRS, -bundled/-vendored suffixes, and agent worktrees while keeping regular worktrees', t => {
  const root = makeTempDir(t)

  const skippedNames = [...SKIP_DIRS, 'foo-bundled', 'bar-vendored']
  for (const name of skippedNames) {
    const dir = path.join(root, name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'Package.swift'), '// skipped\n')
  }

  const worktreePkg = path.join(root, '.claude', 'worktrees', 'sess-1')
  mkdirSync(worktreePkg, { recursive: true })
  writeFileSync(path.join(worktreePkg, 'Package.swift'), '// agent worktree\n')

  const ownedWorktreesPkg = path.join(root, 'worktrees', 'owned')
  mkdirSync(ownedWorktreesPkg, { recursive: true })
  writeFileSync(
    path.join(ownedWorktreesPkg, 'Package.swift'),
    '// owned worktree\n',
  )

  assert.deepEqual(findSwiftTargetDirs(root), [
    normalizePath(ownedWorktreesPkg),
  ])
})

test('findSwiftTargetDirs skips missing/unreadable directories and broken symlinks without throwing', t => {
  const root = makeTempDir(t)

  assert.deepEqual(findSwiftTargetDirs(path.join(root, 'does-not-exist')), [])

  const fileAsRoot = path.join(root, 'not-a-dir')
  writeFileSync(fileAsRoot, 'file\n')
  assert.deepEqual(findSwiftTargetDirs(fileAsRoot), [])

  const validDir = path.join(root, 'valid')
  mkdirSync(validDir, { recursive: true })
  writeFileSync(path.join(validDir, 'Package.swift'), '// valid\n')
  symlinkSync(path.join(root, 'missing-target'), path.join(root, 'broken-link'))

  assert.deepEqual(findSwiftTargetDirs(root), [normalizePath(validDir)])
})
