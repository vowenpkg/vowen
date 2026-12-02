import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { discoverRepoSetup } from '../../../../.vowen/scripts/member/repo-setup.mts'

function makeTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'repo-setup-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

test('discoverRepoSetup returns an empty list when scripts/repo/setup is absent', t => {
  const repoRoot = makeTempRepo(t)
  assert.deepEqual(discoverRepoSetup(repoRoot), [])
})

test('discoverRepoSetup returns an empty list when scripts/repo/setup is empty', t => {
  const repoRoot = makeTempRepo(t)
  mkdirSync(path.join(repoRoot, 'scripts', 'repo', 'setup'), {
    recursive: true,
  })
  assert.deepEqual(discoverRepoSetup(repoRoot), [])
})

test('discoverRepoSetup filters to .mts files and returns sorted repo-relative paths', t => {
  const repoRoot = makeTempRepo(t)
  const setupDir = path.join(repoRoot, 'scripts', 'repo', 'setup')
  mkdirSync(setupDir, { recursive: true })

  writeFileSync(path.join(setupDir, 'README.md'), '# docs\n')
  writeFileSync(path.join(setupDir, 'helper.mjs'), 'export {}\n')
  writeFileSync(path.join(setupDir, '02-trusted-publisher.mts'), '')
  writeFileSync(path.join(setupDir, '01-native-host.mts'), '')
  writeFileSync(path.join(setupDir, 'alpha.mts'), '')

  assert.deepEqual(discoverRepoSetup(repoRoot), [
    'scripts/repo/setup/01-native-host.mts',
    'scripts/repo/setup/02-trusted-publisher.mts',
    'scripts/repo/setup/alpha.mts',
  ])
})
