import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkCargoConfig,
  checkCargoTomlText,
  runCheckCargoConfigCli,
} from '../../../../packages/check/code-is-law/check-cargo-config.mts'

test('checkCargoTomlText catches wildcard versions, plaintext HTTP, and unpinned git deps', () => {
  const clean = [
    '[package]',
    'name = "demo"',
    '[dependencies]',
    'serde = "1.0.210"',
    'pinned = { git = "https://github.com/example/crate.git", rev = "abc1234" }',
  ].join('\n')
  assert.deepEqual(checkCargoTomlText('Cargo.toml', clean), [])

  const bad = [
    '[dependencies]',
    'wild = "*"',
    'plain = { git = "http://example.com/crate.git" }',
  ].join('\n')
  assert.deepEqual(
    checkCargoTomlText('Cargo.toml', bad).map(v => v.rule),
    [
      'cargo-wildcard-version',
      'cargo-plaintext-url',
      'cargo-unpinned-git-dep',
    ],
  )
})

test('checkCargoConfig runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-cargo-'))
  try {
    assert.equal(checkCargoConfig(root).checkedFiles, 0)
    assert.equal(runCheckCargoConfigCli([], root), 0)
    assert.equal(runCheckCargoConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'Cargo.toml'),
      '[dependencies]\nfoo = "*"\n',
    )
    assert.equal(runCheckCargoConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-cargo-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkCargoConfig().ok, true)
})
