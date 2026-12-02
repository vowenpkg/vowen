import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  checkNpmPackage,
  checkGitHubRelease,
  releaseChecks,
} from '../../../../packages/check/repo/checks.mts'

test('publish validation rejects private or incomplete npm manifests without publishing', () => {
  const root = mkdtempSync(join(tmpdir(), 'vowen-publish-check-'))
  try {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ private: true }))
    assert.equal(checkNpmPackage(root).length, 4)
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ name: 'example', version: '1.0.0', files: ['dist'] }),
    )
    assert.deepEqual(checkNpmPackage(root), [])
    assert.throws(() => checkNpmPackage(root, '../outside.json'), /escapes/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('GitHub release checks validate declared tags/assets separately from package publishing', () => {
  const root = mkdtempSync(join(tmpdir(), 'vowen-release-check-'))
  try {
    writeFileSync(join(root, 'asset.zip'), 'fixture')
    assert.deepEqual(
      checkGitHubRelease(root, { tag: 'v1.0.0', assets: ['asset.zip'] }),
      [],
    )
    assert.equal(
      checkGitHubRelease(root, {
        tag: 'bad tag',
        assets: ['missing.zip', '../escape', 'missing.zip'],
      }).length,
      5,
    )
    assert.match(releaseChecks(root, 'release')[0]!, /GitHub releases/)
    mkdirSync(join(root, '.config'))
    writeFileSync(
      join(root, '.config/publish.json'),
      JSON.stringify({ registry: 'cargo' }),
    )
    assert.match(releaseChecks(root, 'publish')[0]!, /crates.io or Homebrew/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
