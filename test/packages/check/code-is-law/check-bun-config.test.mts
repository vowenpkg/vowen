import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkBunConfig,
  checkBunConfigText,
  runCheckBunConfigCli,
} from '../../../../packages/check/code-is-law/check-bun-config.mts'

test('checkBunConfigText catches disabled lockfiles, plaintext registries, auto="force", and telemetry=true', () => {
  const clean = [
    '# bunfig',
    'telemetry = false',
    '[install]',
    'frozenLockfile = true',
    'registry = "https://registry.npmjs.org"',
  ].join('\n')
  assert.deepEqual(checkBunConfigText('bunfig.toml', clean), [])

  const bad = [
    'telemetry = true',
    '[install]',
    'frozenLockfile = false',
    'registry = "http://registry.example.com"',
    'auto = "force"',
  ].join('\n')
  assert.deepEqual(
    checkBunConfigText('bunfig.toml', bad).map(v => v.rule),
    [
      'bun-telemetry-enabled',
      'bun-lockfile-disabled',
      'bun-plaintext-registry',
      'bun-auto-install-force',
    ],
  )
})

test('checkBunConfig scans bunfig.toml and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-bun-'))
  try {
    assert.equal(runCheckBunConfigCli([], root), 0)
    writeFileSync(path.join(root, 'bunfig.toml'), 'telemetry = false\n')
    assert.equal(runCheckBunConfigCli([], root), 0)
    assert.equal(runCheckBunConfigCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'bunfig.toml'), 'telemetry = true\n')
    assert.equal(runCheckBunConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkBunConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-bun-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
