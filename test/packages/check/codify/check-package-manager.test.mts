import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkPackageManager,
  checkPackageManagerSpec,
  runCheckPackageManagerCli,
} from '../../../../packages/check/codify/check-package-manager.mts'

test('checkPackageManagerSpec validates exact semver pins', () => {
  assert.equal(checkPackageManagerSpec(undefined), undefined)
  assert.equal(checkPackageManagerSpec('pnpm@12.30.1'), undefined)
  assert.equal(
    checkPackageManagerSpec('pnpm@12.30.1+sha512.abcdef0123'),
    undefined,
  )
  assert.equal(checkPackageManagerSpec('pnpm@12.25.1'), undefined)
  assert.equal(
    checkPackageManagerSpec('pnpm@12.25.1+sha512.abcdef0123'),
    undefined,
  )
  assert.equal(
    checkPackageManagerSpec('pnpm@latest')?.rule,
    'pkg-manager-unpinned',
  )
  assert.equal(checkPackageManagerSpec(123)?.rule, 'pkg-manager-unpinned')
})

test('checkPackageManager flags competing lockfiles, bad pins, and passes live Vowen', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-pkgmgr-'))
  try {
    writeFileSync(path.join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n")
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ packageManager: 'pnpm@12.25.1' }),
    )
    assert.equal(runCheckPackageManagerCli([], root), 0)
    assert.equal(runCheckPackageManagerCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'package.json'), '{bad json')
    assert.equal(checkPackageManager(root).ok, true)

    writeFileSync(path.join(root, 'package-lock.json'), '{}\n')
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ packageManager: 'pnpm@^12.0.0' }),
    )
    assert.deepEqual(
      checkPackageManager(root).violations.map(v => v.rule),
      ['pkg-manager-competing-lockfiles', 'pkg-manager-unpinned'],
    )
    assert.equal(runCheckPackageManagerCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/codify/check-package-manager.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkPackageManager().ok, true)
})
