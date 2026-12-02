import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkLockfileHygiene,
  checkLockfileText,
  runCheckLockfileHygieneCli,
} from '../../../../packages/check/code-is-law/check-lockfile-hygiene.mts'

test('checkLockfileText catches plaintext tarballs, personal file paths, and conflict markers', () => {
  const clean = [
    "lockfileVersion: '9.0'",
    'packages:',
    '  foo@1.0.0:',
    '    resolution: {tarball: https://registry.npmjs.org/foo/-/foo-1.0.0.tgz}',
    '    local: file:../local-pkg',
  ].join('\n')
  assert.deepEqual(checkLockfileText(clean), [])

  const bad = [
    '  bar@1.0.0:',
    '    resolution: {tarball: http://insecure.example/bar.tgz}',
    '    specifier: file:/Users/realperson/dev/pkg',
    '<<<<<<< HEAD',
  ].join('\n')
  assert.deepEqual(
    checkLockfileText(bad).map(v => v.rule),
    [
      'lockfile-plaintext-tarball',
      'lockfile-personal-file-path',
      'lockfile-conflict-marker',
    ],
  )
})

test('checkLockfileHygiene handles missing, oversized, clean, dirty, and live Vowen lockfile', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-lock-'))
  try {
    assert.equal(checkLockfileHygiene(root).present, false)
    assert.equal(runCheckLockfileHygieneCli([], root), 0)

    writeFileSync(path.join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n")
    assert.equal(checkLockfileHygiene(root, 4).ok, true)
    assert.equal(runCheckLockfileHygieneCli([], root), 0)
    assert.equal(runCheckLockfileHygieneCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'pnpm-lock.yaml'),
      'tarball: http://evil.example/a.tgz\n',
    )
    assert.equal(runCheckLockfileHygieneCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-lockfile-hygiene.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkLockfileHygiene().ok, true)
})
