import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import {
  parseCliArgs,
  selectOwnCargoManifests,
} from '../../../../../.vowen/scripts/update/cargo/cli.mts'

test('selectOwnCargoManifests returns a copy of all manifests when manifestPath is undefined', () => {
  const manifests = ['/repo/Cargo.toml', '/repo/crates/app/Cargo.toml']
  const selected = selectOwnCargoManifests('/repo', manifests, undefined)
  assert.deepEqual(selected, manifests)
  assert.notEqual(selected, manifests)
})

test('selectOwnCargoManifests selects a valid root-relative own manifest', () => {
  const root = path.resolve('/tmp/vowen-cargo-cli-root')
  const rootManifest = path.join(root, 'Cargo.toml')
  const crateManifest = path.join(root, 'crates', 'core', 'Cargo.toml')
  const manifests = [rootManifest, crateManifest]

  assert.deepEqual(
    selectOwnCargoManifests(root, manifests, './crates/core/Cargo.toml'),
    [crateManifest],
  )
  assert.deepEqual(selectOwnCargoManifests(root, manifests, 'Cargo.toml'), [
    rootManifest,
  ])
})

test('selectOwnCargoManifests rejects empty, absolute, escaping, and unknown paths', () => {
  const root = path.resolve('/tmp/vowen-cargo-cli-root')
  const manifests = [path.join(root, 'Cargo.toml')]

  assert.throws(
    () => selectOwnCargoManifests(root, manifests, ''),
    /path is not an existing own Cargo\.toml/,
  )
  assert.throws(
    () => selectOwnCargoManifests(root, manifests, '/etc/Cargo.toml'),
    /path must be relative/,
  )
  assert.throws(
    () => selectOwnCargoManifests(root, manifests, 'C:\\repo\\Cargo.toml'),
    /path must be relative/,
  )
  assert.throws(
    () => selectOwnCargoManifests(root, manifests, '..'),
    /path escapes the repository root/,
  )
  assert.throws(
    () => selectOwnCargoManifests(root, manifests, '../other/Cargo.toml'),
    /path escapes the repository root/,
  )
  assert.throws(
    () => selectOwnCargoManifests(root, manifests, 'crates/missing/Cargo.toml'),
    /path is not an existing own Cargo\.toml/,
  )
})

test('parseCliArgs parses defaults, separate-token flags, and equals flags', () => {
  assert.deepEqual(parseCliArgs([]), {
    apply: true,
    manifestPath: undefined,
    packageName: undefined,
    precise: undefined,
    soakDays: undefined,
    workspace: false,
  })

  assert.deepEqual(
    parseCliArgs([
      '--dry-run',
      '--workspace',
      '--manifest-path',
      'crates/a/Cargo.toml',
      '--package',
      'serde',
      '--precise',
      '1.0.210',
      '--soak-days',
      '7',
    ]),
    {
      apply: false,
      manifestPath: 'crates/a/Cargo.toml',
      packageName: 'serde',
      precise: '1.0.210',
      soakDays: 7,
      workspace: true,
    },
  )

  assert.deepEqual(
    parseCliArgs([
      '--manifest-path=Cargo.toml',
      '--package=tokio',
      '--precise=1.40.0',
      '--soak-days=14',
    ]),
    {
      apply: true,
      manifestPath: 'Cargo.toml',
      packageName: 'tokio',
      precise: '1.40.0',
      soakDays: 14,
      workspace: false,
    },
  )

  const nonNumeric = parseCliArgs(['--soak-days', 'abc'])
  assert.equal(Number.isNaN(nonNumeric.soakDays), true)
})

test('parseCliArgs rejects unknown flags, missing flag values, and --precise without --package', () => {
  assert.throws(
    () => parseCliArgs(['--unknown-flag']),
    /unrecognized flag --unknown-flag/,
  )
  assert.throws(
    () => parseCliArgs(['--workspace=true']),
    /--workspace takes no value/,
  )
  assert.throws(
    () => parseCliArgs(['--manifest-path']),
    /missing value for --manifest-path.*end of argv/s,
  )
  assert.throws(
    () => parseCliArgs(['--manifest-path=']),
    /missing value for --manifest-path/,
  )
  assert.throws(
    () => parseCliArgs(['--package', '--workspace']),
    /missing value for --package/,
  )
  assert.throws(
    () => parseCliArgs(['--package=']),
    /missing value for --package/,
  )
  assert.throws(
    () => parseCliArgs(['--precise']),
    /missing value for --precise/,
  )
  assert.throws(
    () => parseCliArgs(['--precise=']),
    /missing value for --precise/,
  )
  assert.throws(
    () => parseCliArgs(['--precise', '1.2.3']),
    /--precise requires a package/,
  )
})
