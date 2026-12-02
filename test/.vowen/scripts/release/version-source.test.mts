import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  isVersionSourceManifest,
  readVersionSource,
} from '../../../../.vowen/scripts/release/version-source.mts'

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-version-source-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeRepoConfig(repoRoot: string, rawContent: string): void {
  const cfgPath = path.join(repoRoot, '.config', 'repo', 'vowen.json')
  mkdirSync(path.dirname(cfgPath), { recursive: true })
  writeFileSync(cfgPath, rawContent)
}

test('readVersionSource returns undefined when config is missing, invalid, or undeclared', t => {
  const missingRepo = createTempDir(t)
  assert.equal(readVersionSource(missingRepo), undefined)

  const invalidJsonRepo = createTempDir(t)
  writeRepoConfig(invalidJsonRepo, '{not valid json')
  assert.equal(readVersionSource(invalidJsonRepo), undefined)

  const undeclaredRepo = createTempDir(t)
  writeRepoConfig(undeclaredRepo, JSON.stringify({ release: {} }))
  assert.equal(readVersionSource(undeclaredRepo), undefined)

  const emptyStringRepo = createTempDir(t)
  writeRepoConfig(
    emptyStringRepo,
    JSON.stringify({ release: { versionSource: '' } }),
  )
  assert.equal(readVersionSource(emptyStringRepo), undefined)

  const nonStringRepo = createTempDir(t)
  writeRepoConfig(
    nonStringRepo,
    JSON.stringify({ release: { versionSource: 123 } }),
  )
  assert.equal(readVersionSource(nonStringRepo), undefined)
})

test('readVersionSource returns relPath with undefined version when manifest is missing, malformed, or unversioned', t => {
  const missingManifestRepo = createTempDir(t)
  writeRepoConfig(
    missingManifestRepo,
    JSON.stringify({
      release: { versionSource: 'packages\\app\\package.json' },
    }),
  )
  assert.deepEqual(readVersionSource(missingManifestRepo), {
    relPath: 'packages/app/package.json',
    version: undefined,
  })

  const badManifestRepo = createTempDir(t)
  writeRepoConfig(
    badManifestRepo,
    JSON.stringify({ release: { versionSource: './package.json' } }),
  )
  writeFileSync(path.join(badManifestRepo, 'package.json'), '{bad json')
  assert.deepEqual(readVersionSource(badManifestRepo), {
    relPath: 'package.json',
    version: undefined,
  })

  const unversionedRepo = createTempDir(t)
  writeRepoConfig(
    unversionedRepo,
    JSON.stringify({ release: { versionSource: 'package.json' } }),
  )
  writeFileSync(
    path.join(unversionedRepo, 'package.json'),
    JSON.stringify({ name: 'app', version: 42 }),
  )
  assert.deepEqual(readVersionSource(unversionedRepo), {
    relPath: 'package.json',
    version: undefined,
  })
})

test('readVersionSource reads declared manifest version', t => {
  const repo = createTempDir(t)
  writeRepoConfig(
    repo,
    JSON.stringify({
      release: { versionSource: 'packages/core/package.json' },
    }),
  )
  const manifestPath = path.join(repo, 'packages', 'core', 'package.json')
  mkdirSync(path.dirname(manifestPath), { recursive: true })
  writeFileSync(
    manifestPath,
    JSON.stringify({ name: '@example/core', private: true, version: '4.5.6' }),
  )

  assert.deepEqual(readVersionSource(repo), {
    relPath: 'packages/core/package.json',
    version: '4.5.6',
  })
})

test('isVersionSourceManifest compares normalized paths and handles undefined source', () => {
  assert.equal(isVersionSourceManifest('package.json', undefined), false)

  const source = {
    relPath: 'packages/core/package.json',
    version: '1.0.0',
  }
  assert.equal(
    isVersionSourceManifest('packages/core/package.json', source),
    true,
  )
  assert.equal(
    isVersionSourceManifest('.\\packages\\core\\package.json', source),
    true,
  )
  assert.equal(
    isVersionSourceManifest('packages/other/package.json', source),
    false,
  )
})
