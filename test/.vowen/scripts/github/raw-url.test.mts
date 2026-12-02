import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  RAW_HEAD_REF,
  isPublishedPackage,
  missingGitHubSlugMessage,
  parseGitHubSlug,
  rawAssetUrl,
  rawBaseUrl,
  readRepositoryField,
  repoGitHubSlug,
} from '../../../../.vowen/scripts/github/raw-url.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-raw-url-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('parseGitHubSlug parses supported GitHub repository shapes and rejects others', () => {
  assert.equal(parseGitHubSlug(undefined), undefined)
  assert.equal(parseGitHubSlug(''), undefined)
  assert.equal(parseGitHubSlug({}), undefined)
  assert.equal(parseGitHubSlug({ url: '' }), undefined)
  assert.equal(parseGitHubSlug('https://gitlab.com/org/repo.git'), undefined)
  assert.equal(parseGitHubSlug('invalid-slug'), undefined)

  assert.equal(
    parseGitHubSlug('git+https://github.com/example-org/vowen-lib.git'),
    'example-org/vowen-lib',
  )
  assert.equal(
    parseGitHubSlug({
      url: 'https://github.com/example-org/vowen-lib#readme',
    }),
    'example-org/vowen-lib',
  )
  assert.equal(
    parseGitHubSlug('git@github.com:example-org/vowen-lib.git?foo=bar'),
    'example-org/vowen-lib',
  )
  assert.equal(
    parseGitHubSlug('https://github.com/example-org/vowen-lib'),
    'example-org/vowen-lib',
  )
  assert.equal(
    parseGitHubSlug('example-org/vowen-lib'),
    'example-org/vowen-lib',
  )
  assert.equal(
    parseGitHubSlug('example-org/vowen-lib.git'),
    'example-org/vowen-lib',
  )
})

test('rawBaseUrl and rawAssetUrl format raw.githubusercontent.com URLs', () => {
  assert.equal(RAW_HEAD_REF, 'HEAD')
  assert.equal(
    rawBaseUrl('example-org/vowen-lib', 'v1.2.3'),
    'https://raw.githubusercontent.com/example-org/vowen-lib/v1.2.3/',
  )
  assert.equal(
    rawAssetUrl('example-org/vowen-lib', 'assets/coverage.svg'),
    'https://raw.githubusercontent.com/example-org/vowen-lib/HEAD/assets/coverage.svg',
  )
})

test('readRepositoryField and repoGitHubSlug read package.json safely', t => {
  const missingDir = makeTempDir(t)
  assert.equal(readRepositoryField(missingDir), undefined)
  assert.equal(repoGitHubSlug(missingDir), undefined)

  const invalidJsonDir = makeTempDir(t)
  writeFileSync(path.join(invalidJsonDir, 'package.json'), '{bad json')
  assert.equal(readRepositoryField(invalidJsonDir), undefined)

  const nullJsonDir = makeTempDir(t)
  writeFileSync(path.join(nullJsonDir, 'package.json'), 'null')
  assert.equal(readRepositoryField(nullJsonDir), undefined)

  const scalarJsonDir = makeTempDir(t)
  writeFileSync(path.join(scalarJsonDir, 'package.json'), '123')
  assert.equal(readRepositoryField(scalarJsonDir), undefined)

  const stringRepoDir = makeTempDir(t)
  writeFileSync(
    path.join(stringRepoDir, 'package.json'),
    JSON.stringify({ repository: 'example-org/pkg' }),
  )
  assert.equal(readRepositoryField(stringRepoDir), 'example-org/pkg')
  assert.equal(repoGitHubSlug(stringRepoDir), 'example-org/pkg')

  const objectRepoDir = makeTempDir(t)
  writeFileSync(
    path.join(objectRepoDir, 'package.json'),
    JSON.stringify({
      repository: {
        type: 'git',
        url: 'git+https://github.com/example-org/obj-pkg.git',
      },
    }),
  )
  assert.deepEqual(readRepositoryField(objectRepoDir), {
    url: 'git+https://github.com/example-org/obj-pkg.git',
  })
  assert.equal(repoGitHubSlug(objectRepoDir), 'example-org/obj-pkg')

  const badObjectRepoDir = makeTempDir(t)
  writeFileSync(
    path.join(badObjectRepoDir, 'package.json'),
    JSON.stringify({ repository: { url: 42 } }),
  )
  assert.equal(readRepositoryField(badObjectRepoDir), undefined)

  const nonStringRepoDir = makeTempDir(t)
  writeFileSync(
    path.join(nonStringRepoDir, 'package.json'),
    JSON.stringify({ repository: null }),
  )
  assert.equal(readRepositoryField(nonStringRepoDir), undefined)
})

test('isPublishedPackage checks workspace members and root manifest', t => {
  const noManifestDir = makeTempDir(t)
  assert.equal(isPublishedPackage(noManifestDir), true)

  const invalidRootDir = makeTempDir(t)
  writeFileSync(path.join(invalidRootDir, 'package.json'), '{broken')
  assert.equal(isPublishedPackage(invalidRootDir), true)

  const nullRootDir = makeTempDir(t)
  writeFileSync(path.join(nullRootDir, 'package.json'), 'null')
  assert.equal(isPublishedPackage(nullRootDir), true)

  const privateRootDir = makeTempDir(t)
  writeFileSync(
    path.join(privateRootDir, 'package.json'),
    JSON.stringify({ private: true }),
  )
  mkdirSync(path.join(privateRootDir, 'npm', 'no-manifest'), {
    recursive: true,
  })
  mkdirSync(path.join(privateRootDir, 'packages', 'bad-json'), {
    recursive: true,
  })
  writeFileSync(
    path.join(privateRootDir, 'packages', 'bad-json', 'package.json'),
    '{not-json',
  )
  mkdirSync(path.join(privateRootDir, 'napi', 'null-json'), {
    recursive: true,
  })
  writeFileSync(
    path.join(privateRootDir, 'napi', 'null-json', 'package.json'),
    'null',
  )
  mkdirSync(path.join(privateRootDir, 'crates', 'private-crate'), {
    recursive: true,
  })
  writeFileSync(
    path.join(privateRootDir, 'crates', 'private-crate', 'package.json'),
    JSON.stringify({ private: true }),
  )
  assert.equal(isPublishedPackage(privateRootDir), false)

  const publicMemberDir = makeTempDir(t)
  writeFileSync(
    path.join(publicMemberDir, 'package.json'),
    JSON.stringify({ private: true }),
  )
  mkdirSync(path.join(publicMemberDir, 'packages', 'pub-pkg'), {
    recursive: true,
  })
  writeFileSync(
    path.join(publicMemberDir, 'packages', 'pub-pkg', 'package.json'),
    JSON.stringify({ name: 'pub-pkg' }),
  )
  assert.equal(isPublishedPackage(publicMemberDir), true)

  const publicRootDir = makeTempDir(t)
  writeFileSync(
    path.join(publicRootDir, 'package.json'),
    JSON.stringify({ name: 'pub-root', private: false }),
  )
  assert.equal(isPublishedPackage(publicRootDir), true)
})

test('missingGitHubSlugMessage formats missing and unparseable repository fields', t => {
  const missingDir = makeTempDir(t)
  const missingMsg = missingGitHubSlugMessage(missingDir)
  assert.match(missingMsg, /Saw: no usable `repository` field;/)
  assert.match(
    missingMsg,
    new RegExp(
      path
        .join(missingDir, 'package.json')
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
    ),
  )

  const stringDir = makeTempDir(t)
  writeFileSync(
    path.join(stringDir, 'package.json'),
    JSON.stringify({ repository: 'https://gitlab.com/org/repo.git' }),
  )
  assert.match(
    missingGitHubSlugMessage(stringDir),
    /Saw: `repository` resolved to "https:\/\/gitlab\.com\/org\/repo\.git";/,
  )

  const objectDir = makeTempDir(t)
  writeFileSync(
    path.join(objectDir, 'package.json'),
    JSON.stringify({ repository: { url: 'https://bitbucket.org/org/repo' } }),
  )
  assert.match(
    missingGitHubSlugMessage(objectDir),
    /Saw: `repository` resolved to "https:\/\/bitbucket\.org\/org\/repo";/,
  )
})
