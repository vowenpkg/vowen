import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  expandLanePaths,
  hasGlobMagic,
} from '../../../../.vowen/scripts/cover/lane-paths.mts'

function makeTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lane-paths-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('hasGlobMagic detects glob metacharacters and rejects literal paths', () => {
  assert.equal(hasGlobMagic('crates/core'), false)
  assert.equal(hasGlobMagic('packages/app/src'), false)
  assert.equal(hasGlobMagic('packages/*'), true)
  assert.equal(hasGlobMagic('packages/?'), true)
  assert.equal(hasGlobMagic('packages/[ab]'), true)
  assert.equal(hasGlobMagic('packages/{a,b}'), true)
  assert.equal(hasGlobMagic('packages/!a'), true)
})

test('expandLanePaths keeps normalized literal paths in stable deduplicated order', t => {
  const repoRoot = makeTempRepo(t)
  assert.deepEqual(
    expandLanePaths(repoRoot, [
      'crates\\core',
      './crates/core',
      'crates/api/',
      'crates/core',
    ]),
    ['crates/core', 'crates/api'],
  )
})

test('expandLanePaths catches missing path reference when expanding glob matches', t => {
  const repoRoot = makeTempRepo(t)
  mkdirSync(path.join(repoRoot, 'packages', 'alpha'), { recursive: true })
  writeFileSync(path.join(repoRoot, 'packages', 'file.txt'), 'not a dir')

  assert.deepEqual(expandLanePaths(repoRoot, ['packages/*', 'none/*']), [])
})
