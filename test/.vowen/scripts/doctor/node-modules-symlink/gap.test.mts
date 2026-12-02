import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import {
  formatForeignNodeModulesFinding,
  formatReinstallFailedFinding,
  isForeignNodeModulesSymlink,
} from '../../../../../.vowen/scripts/doctor/node-modules-symlink/gap.mts'

test('isForeignNodeModulesSymlink returns false for absent or in-repo targets', () => {
  const repoRoot = path.resolve('/tmp/worktrees/feature-a')

  assert.equal(isForeignNodeModulesSymlink(repoRoot, undefined), false)
  assert.equal(isForeignNodeModulesSymlink(repoRoot, ''), false)
  assert.equal(isForeignNodeModulesSymlink(repoRoot, repoRoot), false)
  assert.equal(
    isForeignNodeModulesSymlink(
      repoRoot,
      path.join(repoRoot, 'packages', 'app', 'node_modules'),
    ),
    false,
  )
})

test('isForeignNodeModulesSymlink returns true for targets outside repoRoot', () => {
  const repoRoot = path.resolve('/tmp/worktrees/feature-a')

  assert.equal(
    isForeignNodeModulesSymlink(
      repoRoot,
      path.resolve('/tmp/primary-repo/node_modules'),
    ),
    true,
  )
  assert.equal(
    isForeignNodeModulesSymlink(repoRoot, path.resolve('/tmp/worktrees')),
    true,
  )
  assert.equal(
    isForeignNodeModulesSymlink(
      repoRoot,
      path.resolve('/tmp/worktrees/feature-b'),
    ),
    true,
  )
})

test('formatForeignNodeModulesFinding returns fixable finding with link-only instructions', () => {
  const nmPath = '/tmp/worktrees/feature-a/node_modules'
  const target = '/tmp/primary-repo/node_modules'
  const finding = formatForeignNodeModulesFinding(nmPath, target)

  assert.equal(finding.fixable, true)
  assert.equal(finding.what, 'Foreign node_modules symlink in worktree')
  assert.equal(finding.where, nmPath)
  assert.equal(
    finding.saw,
    `node_modules is a symlink into another repo: → ${target}`,
  )
  assert.equal(
    finding.wanted,
    'a real node_modules directory installed inside this worktree',
  )
  assert.match(finding.fix, /rm node_modules/)
  assert.match(finding.fix, /pnpm install --frozen-lockfile/)
})

test('formatReinstallFailedFinding returns non-fixable finding with failure detail', () => {
  const cwd = '/tmp/worktrees/feature-a'
  const finding = formatReinstallFailedFinding(cwd, 'exit status 1')

  assert.equal(finding.fixable, false)
  assert.equal(
    finding.what,
    'Reinstall after removing foreign node_modules symlink failed',
  )
  assert.equal(finding.where, `${cwd} (pnpm install --frozen-lockfile)`)
  assert.equal(finding.saw, 'exit status 1')
  assert.equal(
    finding.wanted,
    'a local node_modules installed from the frozen lockfile',
  )
  assert.match(finding.fix, /Run `pnpm install --frozen-lockfile`/)
})
