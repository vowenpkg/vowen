import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkMiseLock,
  checkMiseLockText,
  runCheckMiseLockCli,
} from '../../../../packages/check/code-is-law/check-mise-lock.mts'

test('checkMiseLockText catches missing version, plaintext URLs, weak checksums, and conflicts', () => {
  const clean = [
    '# generated',
    'lockfile_version = 3',
    'url = "https://nodejs.org/dist/v26.0.0/node.tar.gz"',
    'checksum = "sha256:abcdef"',
  ].join('\n')
  assert.deepEqual(checkMiseLockText(clean), [])

  const bad = [
    '<<<<<<< HEAD',
    'url = "http://insecure.example/bin.tgz"',
    'checksum = "sha1:123456"',
  ].join('\n')
  assert.deepEqual(
    checkMiseLockText(bad).map(v => v.rule),
    [
      'mise-lock-conflict-marker',
      'mise-lock-plaintext-url',
      'mise-lock-weak-checksum',
      'mise-lock-missing-version',
    ],
  )
})

test('checkMiseLock runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-miselock-'))
  try {
    assert.equal(checkMiseLock(root).present, false)
    assert.equal(runCheckMiseLockCli([], root), 0)

    writeFileSync(path.join(root, 'mise.lock'), 'lockfile_version = 3\n')
    assert.equal(runCheckMiseLockCli([], root), 0)
    assert.equal(runCheckMiseLockCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'mise.lock'), 'checksum = "md5:123"\n')
    assert.equal(runCheckMiseLockCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-mise-lock.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkMiseLock().ok, true)
})
