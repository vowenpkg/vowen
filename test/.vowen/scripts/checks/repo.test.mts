import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { discoverRepoChecks } from '../../../../.vowen/scripts/checks/repo.mts'

test('discoverRepoChecks returns empty array when check directory does not exist', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'checks-repo-missing-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.deepEqual(discoverRepoChecks(dir), [])
})

test('discoverRepoChecks returns empty array when check directory is empty', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'checks-repo-empty-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  mkdirSync(path.join(dir, 'scripts', 'repo', 'check'), { recursive: true })
  assert.deepEqual(discoverRepoChecks(dir), [])
})

test('discoverRepoChecks filters .mts files and returns them sorted with relative paths', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'checks-repo-list-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const checkDir = path.join(dir, 'scripts', 'repo', 'check')
  mkdirSync(checkDir, { recursive: true })
  writeFileSync(path.join(checkDir, 'zeta.mts'), '')
  writeFileSync(path.join(checkDir, 'alpha.mts'), '')
  writeFileSync(path.join(checkDir, 'middle.mts'), '')
  writeFileSync(path.join(checkDir, 'ignore.ts'), '')
  writeFileSync(path.join(checkDir, 'README.md'), '')
  writeFileSync(path.join(checkDir, 'helper.mjs'), '')

  assert.deepEqual(discoverRepoChecks(dir), [
    'scripts/repo/check/alpha.mts',
    'scripts/repo/check/middle.mts',
    'scripts/repo/check/zeta.mts',
  ])
})
