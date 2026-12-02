import assert from 'node:assert/strict'
import {
  chmodSync,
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
  cargoManifestIsBuildable,
  findWorkspaceManifests,
  isAgentWorktreePath,
} from '../../../../.vowen/scripts/eco/cargo-workspaces.mts'
import { normalizePath } from '../../../../.vowen/scripts/paths/normalize.mts'

test('isAgentWorktreePath matches .claude/worktrees roots', () => {
  assert.equal(isAgentWorktreePath('.claude/worktrees'), true)
  assert.equal(isAgentWorktreePath('/repo/.claude/worktrees'), true)
  assert.equal(isAgentWorktreePath('C:\\repo\\.claude\\worktrees'), true)

  assert.equal(isAgentWorktreePath('/repo/.claude/worktrees/agent-a'), false)
  assert.equal(isAgentWorktreePath('/repo/worktrees'), false)
  assert.equal(SKIP_DIRS.has('fixtures'), true)
})

test('cargoManifestIsBuildable handles missing, workspace, buildable, and empty manifests', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cargo-buildable-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.equal(
    cargoManifestIsBuildable(path.join(dir, 'missing', 'Cargo.toml')),
    false,
  )

  const wsDir = path.join(dir, 'ws')
  mkdirSync(wsDir, { recursive: true })
  const wsManifest = path.join(wsDir, 'Cargo.toml')
  writeFileSync(wsManifest, '[workspace]\nmembers = ["crates/*"]\n')
  assert.equal(cargoManifestIsBuildable(wsManifest), true)

  const pkgDir = path.join(dir, 'pkg')
  const srcDir = path.join(pkgDir, 'src')
  mkdirSync(srcDir, { recursive: true })
  const pkgManifest = path.join(pkgDir, 'Cargo.toml')
  writeFileSync(pkgManifest, '[package]\nname = "pkg"\nversion = "0.1.0"\n')
  writeFileSync(path.join(srcDir, 'lib.rs'), 'pub fn ok() {}\n')
  assert.equal(cargoManifestIsBuildable(pkgManifest), true)

  const emptyPkgDir = path.join(dir, 'empty-pkg')
  const ignoredSrcDir = path.join(emptyPkgDir, 'fixtures')
  const unreadableDir = path.join(emptyPkgDir, 'locked')
  mkdirSync(ignoredSrcDir, { recursive: true })
  mkdirSync(unreadableDir, { recursive: true })
  const emptyManifest = path.join(emptyPkgDir, 'Cargo.toml')
  writeFileSync(emptyManifest, '[package]\nname = "empty"\nversion = "0.1.0"\n')
  writeFileSync(path.join(ignoredSrcDir, 'sample.rs'), 'fn ignored() {}\n')
  symlinkSync(
    path.join(dir, 'dangling-target'),
    path.join(emptyPkgDir, 'dangling'),
  )
  chmodSync(unreadableDir, 0o000)
  try {
    assert.equal(cargoManifestIsBuildable(emptyManifest), false)
  } finally {
    chmodSync(unreadableDir, 0o755)
  }
})

test('findWorkspaceManifests returns empty list for missing root', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cargo-missing-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.deepEqual(findWorkspaceManifests(path.join(dir, 'nope')), [])
})

test('findWorkspaceManifests keeps outermost manifests and skips ignored trees', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cargo-ws-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const appDir = path.join(dir, 'app')
  const memberDir = path.join(appDir, 'crates', 'core', 'src')
  mkdirSync(memberDir, { recursive: true })
  const appManifest = path.join(appDir, 'Cargo.toml')
  const memberManifest = path.join(appDir, 'crates', 'core', 'Cargo.toml')
  writeFileSync(appManifest, '[workspace]\nmembers = ["crates/core"]\n')
  writeFileSync(memberManifest, '[package]\nname = "core"\nversion = "0.1.0"\n')
  writeFileSync(path.join(memberDir, 'lib.rs'), 'pub fn core() {}\n')

  // Sibling directory sharing the `app` prefix must NOT be treated as nested.
  const appTwoDir = path.join(dir, 'app-two')
  mkdirSync(path.join(appTwoDir, 'src'), { recursive: true })
  const appTwoManifest = path.join(appTwoDir, 'Cargo.toml')
  writeFileSync(
    appTwoManifest,
    '[package]\nname = "app-two"\nversion = "0.1.0"\n',
  )
  writeFileSync(path.join(appTwoDir, 'src', 'main.rs'), 'fn main() {}\n')

  // Legitimate `worktrees/` directory is preserved; `.claude/worktrees/` is skipped.
  const legitWorktreeDir = path.join(dir, 'worktrees', 'tool')
  mkdirSync(path.join(legitWorktreeDir, 'src'), { recursive: true })
  const legitManifest = path.join(legitWorktreeDir, 'Cargo.toml')
  writeFileSync(legitManifest, '[package]\nname = "tool"\nversion = "0.1.0"\n')
  writeFileSync(path.join(legitWorktreeDir, 'src', 'lib.rs'), '')

  // Unbuildable manifest without any `.rs` files is excluded.
  const fixtureManifestDir = path.join(dir, 'no-rust')
  mkdirSync(fixtureManifestDir, { recursive: true })
  writeFileSync(
    path.join(fixtureManifestDir, 'Cargo.toml'),
    '[package]\nname = "no-rust"\nversion = "0.1.0"\n',
  )

  for (const ignored of [
    'fixtures',
    'target',
    'vendor',
    'node_modules',
    'lib-bundled',
    'dep-vendored',
    path.join('.claude', 'worktrees', 'agent-2'),
  ]) {
    const ignoredDir = path.join(dir, ignored)
    mkdirSync(ignoredDir, { recursive: true })
    writeFileSync(
      path.join(ignoredDir, 'Cargo.toml'),
      '[workspace]\nmembers = []\n',
    )
  }

  symlinkSync(path.join(dir, 'missing-target'), path.join(dir, 'broken-link'))

  assert.deepEqual(
    findWorkspaceManifests(dir),
    [
      normalizePath(appManifest),
      normalizePath(appTwoManifest),
      normalizePath(legitManifest),
    ].toSorted((a, b) => a.length - b.length),
  )
})
