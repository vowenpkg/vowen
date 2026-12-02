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
  SKIP_DIRS,
  findGoModuleDirs,
  isAgentWorktreePath,
} from '../../../../.vowen/scripts/eco/go-workspaces.mts'
import { normalizePath } from '../../../../.vowen/scripts/paths/normalize.mts'

test('SKIP_DIRS includes expected vendored and generated directories', () => {
  for (const dir of [
    '.git',
    'coverage',
    'deps',
    'external',
    'fixtures',
    'node_modules',
    'target',
    'third_party',
    'upstream',
    'vendor',
  ]) {
    assert.equal(SKIP_DIRS.has(dir), true)
  }
  assert.equal(SKIP_DIRS.has('src'), false)
})

test('isAgentWorktreePath detects .claude/worktrees roots only', () => {
  assert.equal(isAgentWorktreePath('.claude/worktrees'), true)
  assert.equal(isAgentWorktreePath('/repo/.claude/worktrees'), true)
  assert.equal(isAgentWorktreePath('C:\\repo\\.claude\\worktrees'), true)

  assert.equal(isAgentWorktreePath('/repo/.claude/worktrees/session-1'), false)
  assert.equal(isAgentWorktreePath('/repo/worktrees'), false)
  assert.equal(isAgentWorktreePath('/repo/not.claude/worktrees'), false)
})

test('findGoModuleDirs returns empty list for missing root', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-go-ws-missing-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.deepEqual(findGoModuleDirs(path.join(dir, 'missing')), [])
})

test('findGoModuleDirs discovers nested Go modules and skips ignored trees', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-go-ws-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const rootMod = dir
  const nestedMod = path.join(dir, 'services', 'api')
  const worktreesMod = path.join(dir, 'worktrees', 'helper')

  mkdirSync(nestedMod, { recursive: true })
  mkdirSync(worktreesMod, { recursive: true })
  writeFileSync(path.join(rootMod, 'go.mod'), 'module example.com/root\n')
  writeFileSync(path.join(rootMod, 'main.go'), 'package main\n')
  writeFileSync(path.join(nestedMod, 'go.mod'), 'module example.com/api\n')
  writeFileSync(
    path.join(worktreesMod, 'go.mod'),
    'module example.com/helper\n',
  )

  for (const ignored of [
    'vendor',
    'node_modules',
    'fixtures',
    '.git',
    'target',
    'third_party',
    'upstream',
    'external',
    'deps',
    'coverage',
    'foo-bundled',
    'bar-vendored',
    path.join('.claude', 'worktrees', 'agent-1'),
  ]) {
    const ignoredDir = path.join(dir, ignored)
    mkdirSync(ignoredDir, { recursive: true })
    writeFileSync(path.join(ignoredDir, 'go.mod'), 'module ignored\n')
  }

  // Broken symlink triggers statSync error path and is skipped cleanly.
  symlinkSync(path.join(dir, 'nonexistent'), path.join(dir, 'broken-link'))

  assert.deepEqual(
    findGoModuleDirs(dir),
    [
      normalizePath(rootMod),
      normalizePath(nestedMod),
      normalizePath(worktreesMod),
    ].toSorted(),
  )
})
