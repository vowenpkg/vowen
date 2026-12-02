import assert from 'node:assert/strict'
import test from 'node:test'

import {
  integrityProvenance,
  integrityValue,
  resolveCatalogAsset,
  resolveGithubReleaseAsset,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/release-asset.mts'

test('integrityValue extracts string or object value and falls back to empty string', () => {
  assert.equal(integrityValue('sha256-abc'), 'sha256-abc')
  assert.equal(integrityValue({ value: 'sha512-xyz' }), 'sha512-xyz')
  assert.equal(integrityValue({ value: 123 }), '')
  assert.equal(integrityValue({}), '')
  assert.equal(integrityValue(null), '')
  assert.equal(integrityValue(42), '')
})

test('integrityProvenance extracts src and date from object integrity or returns empty fields', () => {
  assert.deepEqual(
    integrityProvenance({
      src: 'https://example.invalid/checksums.txt',
      date: '2026-01-01',
    }),
    Object.assign(Object.create(null), {
      src: 'https://example.invalid/checksums.txt',
      date: '2026-01-01',
    }),
  )
  assert.deepEqual(
    integrityProvenance({ src: 123, date: null }),
    Object.assign(Object.create(null), { src: '', date: '' }),
  )
  assert.deepEqual(
    integrityProvenance('sha256-abc'),
    Object.assign(Object.create(null), { src: '', date: '' }),
  )
  assert.deepEqual(
    integrityProvenance(null),
    Object.assign(Object.create(null), { src: '', date: '' }),
  )
})

test('resolveGithubReleaseAsset validates repository, segments, URL binding, and integrity', () => {
  const valid = resolveGithubReleaseAsset(
    {
      origin: 'gh-asset',
      repository: 'github:owner/tool-repo',
      tag: 'v1.2.3',
      version: '1.2.3',
    },
    {
      asset: 'tool-linux-x64.tar.gz',
      integrity: {
        value: 'sha256-deadbeef',
        src: 'https://github.com/owner/tool-repo/releases/tag/v1.2.3',
        date: '2026-02-01',
      },
    },
    'linux-x64',
  )
  assert.deepEqual(
    valid,
    Object.assign(Object.create(null), {
      asset:
        'https://github.com/owner/tool-repo/releases/download/v1.2.3/tool-linux-x64.tar.gz',
      assetName: 'tool-linux-x64.tar.gz',
      integrity: 'sha256-deadbeef',
      repository: 'owner/tool-repo',
      src: 'https://github.com/owner/tool-repo/releases/tag/v1.2.3',
      date: '2026-02-01',
      tag: 'v1.2.3',
      version: '1.2.3',
    }),
  )

  const noVersion = resolveGithubReleaseAsset(
    {
      repository: 'github:owner/tool-repo',
      tag: 'v1.2.3',
    },
    {
      asset: 'tool.zip',
      integrity: 'sha256-cafe',
    },
    'win32-x64',
  )
  assert.equal(noVersion.version, '')

  for (const badRepo of [
    undefined,
    'gitlab:owner/repo',
    'github:only-owner',
    'github:a/b/c',
    'github:/repo',
    'github:owner/',
    'github:owner/re po',
  ]) {
    assert.throws(
      () =>
        resolveGithubReleaseAsset(
          { repository: badRepo, tag: 'v1', version: '1' },
          { asset: 'a.tgz', integrity: 'sha256-1' },
          'linux-x64',
        ),
      /not a github:owner\/repo reference/,
    )
  }

  for (const badTag of [
    undefined,
    '',
    '.',
    '..',
    'v1/2',
    'v1?x',
    'v1#y',
    'v1 2',
  ]) {
    assert.throws(
      () =>
        resolveGithubReleaseAsset(
          { repository: 'github:owner/repo', tag: badTag },
          { asset: 'a.tgz', integrity: 'sha256-1' },
          'linux-x64',
        ),
      /tag is not a safe GitHub release path segment/,
    )
  }

  assert.throws(
    () =>
      resolveGithubReleaseAsset(
        { repository: 'github:owner/repo', tag: 'v1.0.0' },
        { asset: '../evil.tgz', integrity: 'sha256-1' },
        'linux-x64',
      ),
    /platform asset is not a safe GitHub release path segment/,
  )

  assert.throws(
    () =>
      resolveGithubReleaseAsset(
        { repository: 'github:../repo', tag: 'v1.0.0' },
        { asset: 'a.tgz', integrity: 'sha256-1' },
        'linux-x64',
      ),
    /linux-x64 release asset URL failed GitHub binding validation/,
  )

  assert.throws(
    () =>
      resolveGithubReleaseAsset(
        { repository: 'github:owner/repo', tag: 'v1.0.0' },
        { asset: 'a.tgz', integrity: '' },
        'linux-x64',
      ),
    /linux-x64 entry is missing integrity/,
  )
})

test('resolveCatalogAsset dispatches github and HTTPS catalog entries and validates errors', () => {
  const byOrigin = resolveCatalogAsset(
    {
      origin: 'gh-asset',
      repository: 'github:owner/repo',
      tag: 'v2.0.0',
      version: '2.0.0',
    },
    { asset: 'bin.tar.gz', integrity: 'sha256-1234' },
    'darwin-arm64',
  )
  assert.equal(byOrigin.repository, 'owner/repo')

  const byRepoPrefix = resolveCatalogAsset(
    {
      repository: 'github:owner/repo',
      tag: 'v2.0.0',
    },
    { asset: 'bin.tar.gz', integrity: 'sha256-1234' },
    'darwin-arm64',
  )
  assert.equal(byRepoPrefix.tag, 'v2.0.0')

  const httpsAsset = resolveCatalogAsset(
    { origin: 'direct', version: '1.0.0' },
    {
      asset: 'https://downloads.example.invalid/tool.tgz',
      integrity: {
        value: 'sha256-5678',
        src: 'https://downloads.example.invalid/SHASUMS',
        date: '2026-03-01',
      },
    },
    'linux-x64',
  )
  assert.deepEqual(
    httpsAsset,
    Object.assign(Object.create(null), {
      asset: 'https://downloads.example.invalid/tool.tgz',
      integrity: 'sha256-5678',
      src: 'https://downloads.example.invalid/SHASUMS',
      date: '2026-03-01',
      version: '1.0.0',
    }),
  )

  const httpsNoVersion = resolveCatalogAsset(
    { origin: 'direct' },
    {
      asset: 'https://downloads.example.invalid/tool.tgz',
      integrity: 'sha256-5678',
    },
    'linux-x64',
  )
  assert.equal(httpsNoVersion.version, '')

  assert.throws(
    () =>
      resolveCatalogAsset(
        { origin: 'direct', repository: 123 },
        { asset: 'http://insecure.invalid/tool.tgz', integrity: 'sha256-1' },
        'linux-x64',
      ),
    /linux-x64 entry is missing an HTTPS asset URL/,
  )

  assert.throws(
    () =>
      resolveCatalogAsset(
        { origin: 'direct' },
        { asset: 'https://downloads.example.invalid/tool.tgz', integrity: {} },
        'linux-x64',
      ),
    /linux-x64 entry is missing integrity/,
  )
})
