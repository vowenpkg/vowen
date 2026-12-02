import assert from 'node:assert/strict'
import test from 'node:test'

import {
  cargoManifestEditNudge,
  cargoSubcommand,
  findUnlockedCargoInvocations,
  touchesCargoDependencySurface,
} from '../../../../../../../../../template/base/conditional/cargo/.claude/hooks/vowen/cargo-locked-guard/policy.mts'

test('cargoSubcommand handles toolchain and global options', () => {
  assert.equal(cargoSubcommand(['+1.100.1', 'test']), 'test')
  assert.equal(
    cargoSubcommand(['--config', 'net.offline=true', 'build']),
    'build',
  )
  assert.equal(cargoSubcommand(['--locked', 'check']), 'check')
  assert.equal(cargoSubcommand(['--verbose', 'build']), 'build')
  assert.equal(cargoSubcommand(['-q', 'test']), 'test')
  assert.equal(cargoSubcommand(['--locked']), undefined)
  assert.equal(cargoSubcommand([]), undefined)
  assert.equal(cargoSubcommand(['--', 'test']), undefined)
})

test('findUnlockedCargoInvocations identifies missing lock flags', () => {
  assert.deepEqual(
    findUnlockedCargoInvocations([
      { binary: 'cargo', args: ['test'] },
      { binary: '/toolchain/bin/cargo', args: ['+stable', 'build'] },
      { binary: 'cargo', args: ['check', '--locked'] },
      { binary: 'cargo', args: ['build', '--frozen'] },
      { binary: 'cargo', args: ['test', '--', '--locked'] },
      { binary: 'cargo', args: ['update'] },
      { binary: 'rustc', args: ['test'] },
    ]),
    [{ subcommand: 'test' }, { subcommand: 'build' }, { subcommand: 'test' }],
  )
})

test('manifest detector covers dependency and build declarations only', () => {
  assert.equal(
    touchesCargoDependencySurface(
      'crate/Cargo.toml',
      '[dependencies]\nserde = "1.0"',
    ),
    true,
  )
  assert.equal(
    touchesCargoDependencySurface(
      'Cargo.toml',
      'serde = { git = "https://example.test/serde" }',
    ),
    true,
  )
  assert.equal(
    touchesCargoDependencySurface('Cargo.toml', 'build = "build.rs"'),
    true,
  )
  assert.equal(
    touchesCargoDependencySurface('Cargo.toml', 'proc-macro = true'),
    true,
  )
  assert.equal(
    touchesCargoDependencySurface('Cargo.toml', 'unsafe_code = "forbid"'),
    false,
  )
  assert.equal(
    touchesCargoDependencySurface('Cargo.toml', 'version = "0.1.0"'),
    false,
  )
  assert.equal(
    touchesCargoDependencySurface('README.md', 'serde = "1.0"'),
    false,
  )
  assert.equal(touchesCargoDependencySurface('Cargo.toml', undefined), false)
  assert.equal(touchesCargoDependencySurface('Cargo.toml', ''), false)
  assert.equal(
    touchesCargoDependencySurface(
      'crate\\Cargo.toml',
      '[dependencies]\nserde = "1.0"',
    ),
    true,
  )
  assert.equal(
    cargoManifestEditNudge('Cargo.toml', '[dependencies]\nserde = "1.0"'),
    'cargo-locked-guard: Cargo dependencies/build settings changed. Review Cargo.lock, inspect `cargo tree --locked --edges normal,build`, and review new build.rs or proc-macro code. Cargo has no no-build setting; this is a review prompt.',
  )
  assert.equal(
    cargoManifestEditNudge('Cargo.toml', 'version = "0.1.0"'),
    undefined,
  )
})
