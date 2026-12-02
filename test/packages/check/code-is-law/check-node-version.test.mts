import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkNodeVersion,
  checkNodeVersionText,
  runCheckNodeVersionCli,
} from '../../../../packages/check/code-is-law/check-node-version.mts'

test('checkNodeVersionText validates pin format, LF, mise sync, and engines minimum', () => {
  assert.deepEqual(
    checkNodeVersionText('.node-version', '26.1.0\n', {
      miseNode: '26.1.0',
      minEngineMajor: 26,
    }),
    [],
  )
  assert.deepEqual(
    checkNodeVersionText('.node-version', 'lts/*\r\n').map(v => v.rule),
    ['node-version-crlf', 'node-version-invalid'],
  )
  assert.deepEqual(
    checkNodeVersionText('.node-version', '\n').map(v => v.rule),
    ['node-version-invalid'],
  )
  assert.deepEqual(
    checkNodeVersionText('.node-version', '24.0.0\n', {
      miseNode: '26.0.0',
      minEngineMajor: 26,
    }).map(v => v.rule),
    ['node-version-mise-mismatch', 'node-version-below-engine'],
  )
})

test('checkNodeVersion runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-nodever-'))
  try {
    assert.equal(runCheckNodeVersionCli([], root), 0)

    writeFileSync(path.join(root, '.node-version'), '26.2.0\n')
    writeFileSync(
      path.join(root, '.mise.toml'),
      '[env]\nFOO="1"\n[tools]\nnode = "26.2.0"\n',
    )
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ engines: { node: '>=26' } }),
    )
    assert.equal(runCheckNodeVersionCli([], root), 0)
    assert.equal(runCheckNodeVersionCli(['--json'], root), 0)

    writeFileSync(path.join(root, '.mise.toml'), '[tools]\npython = "3.12"\n')
    writeFileSync(path.join(root, 'package.json'), '{bad json')
    assert.equal(checkNodeVersion(root).ok, true)

    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ engines: { node: 'invalid' } }),
    )
    assert.equal(checkNodeVersion(root).ok, true)
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ engines: {} }),
    )
    assert.equal(checkNodeVersion(root).ok, true)

    writeFileSync(path.join(root, '.nvmrc'), 'latest\n')
    assert.equal(runCheckNodeVersionCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-node-version.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkNodeVersion().ok, true)
})
