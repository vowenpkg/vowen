import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createZipArchive } from '../../../../../.vowen/scripts/artifact/zip.mts'
import {
  GITHUB_RELEASE_ASSET_ARTIFACT,
  GITHUB_RELEASE_ASSET_MANIFEST,
  GITHUB_RELEASE_ASSET_MAX_ARCHIVE_BYTES,
  GITHUB_RELEASE_ASSET_MAX_ENTRIES,
  GITHUB_RELEASE_ASSET_MAX_ENTRY_BYTES,
  githubReleaseAssetArchiveTag,
  parseGithubReleaseAssetArchive,
  stageGithubReleaseAssets,
  verifyGithubReleaseAssetMetadata,
  verifyGithubReleaseAssetRun,
  writeGithubReleaseAssetFiles,
} from '../../../../../.vowen/scripts/release/github/asset-protocol.mts'
import type { GithubReleaseAssetManifest } from '../../../../../.vowen/scripts/release/github/asset-protocol.mts'

const EXPECTED = {
  repository: 'acme/widget',
  workflow: 'release-assets.yml',
  tag: 'v1.2.3',
  sha: '0123456789abcdef0123456789abcdef01234567',
  runId: 42,
  runAttempt: 2,
}

function sha256Hex(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex')
}

function makeValidRun(overrides: Record<string, unknown> = {}) {
  return {
    id: EXPECTED.runId,
    event: 'push',
    path: `.github/workflows/${EXPECTED.workflow}@refs/tags/${EXPECTED.tag}`,
    head_sha: EXPECTED.sha,
    status: 'completed',
    conclusion: 'success',
    run_attempt: EXPECTED.runAttempt,
    repository: { full_name: 'Acme/Widget' },
    head_repository: { full_name: 'ACME/WIDGET' },
    ...overrides,
  }
}

function makeValidMetadata(overrides: Record<string, unknown> = {}) {
  return {
    name: GITHUB_RELEASE_ASSET_ARTIFACT,
    id: 99,
    expired: false,
    workflow_run: { id: EXPECTED.runId },
    size_in_bytes: 512,
    digest: `sha256:${'a'.repeat(64)}`,
    ...overrides,
  }
}

function makeManifest(
  assets: Array<{ path: string; size: number; sha256: string }>,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    schemaVersion: 1,
    repository: EXPECTED.repository,
    workflow: `.github/workflows/${EXPECTED.workflow}`,
    tag: EXPECTED.tag,
    revision: EXPECTED.sha,
    runId: EXPECTED.runId,
    runAttempt: EXPECTED.runAttempt,
    assets,
    ...overrides,
  }
}

function makeArchive(
  files: Record<string, Buffer>,
  manifestOverride?: Buffer | Record<string, unknown>,
): Buffer {
  const manifestData =
    manifestOverride instanceof Buffer
      ? manifestOverride
      : Buffer.from(
          JSON.stringify(
            manifestOverride ??
              makeManifest(
                Object.entries(files).map(([filePath, data]) => ({
                  path: filePath,
                  size: data.length,
                  sha256: sha256Hex(data),
                })),
              ),
          ),
          'utf8',
        )
  return createZipArchive([
    { name: GITHUB_RELEASE_ASSET_MANIFEST, data: manifestData },
    ...Object.entries(files).map(([name, data]) => ({ name, data })),
  ])
}

test('verifyGithubReleaseAssetRun validates identity and optional conclusion', () => {
  const run = verifyGithubReleaseAssetRun(makeValidRun(), {
    repository: EXPECTED.repository,
    sha: EXPECTED.sha,
    workflow: EXPECTED.workflow,
  })
  assert.deepEqual(run, {
    id: EXPECTED.runId,
    status: 'completed',
    conclusion: 'success',
    runAttempt: EXPECTED.runAttempt,
  })

  const withoutConclusion = verifyGithubReleaseAssetRun(
    makeValidRun({ status: 'in_progress', conclusion: null }),
    {
      repository: EXPECTED.repository,
      sha: EXPECTED.sha,
      workflow: EXPECTED.workflow,
    },
  )
  assert.deepEqual(withoutConclusion, {
    id: EXPECTED.runId,
    status: 'in_progress',
    conclusion: undefined,
    runAttempt: EXPECTED.runAttempt,
  })
})

test('verifyGithubReleaseAssetRun rejects invalid run shapes and mismatched fields', () => {
  const invalidInputs: unknown[] = [
    null,
    'not-an-object',
    [],
    makeValidRun({ id: '42' }),
    makeValidRun({ id: 1.5 }),
    makeValidRun({ id: 0 }),
    makeValidRun({ event: 'workflow_dispatch' }),
    makeValidRun({ path: 123 }),
    makeValidRun({ path: '.github/workflows/other.yml@refs/tags/v1.2.3' }),
    makeValidRun({ head_sha: 'deadbeef' }),
    makeValidRun({ status: 200 }),
    makeValidRun({ run_attempt: '2' }),
    makeValidRun({ run_attempt: 1.5 }),
    makeValidRun({ run_attempt: 0 }),
    makeValidRun({ repository: null }),
    makeValidRun({ repository: { full_name: 'other/repo' } }),
    makeValidRun({ head_repository: undefined }),
    makeValidRun({ head_repository: { full_name: 'fork/widget' } }),
  ]

  for (const input of invalidInputs) {
    assert.throws(
      () =>
        verifyGithubReleaseAssetRun(input, {
          repository: EXPECTED.repository,
          sha: EXPECTED.sha,
          workflow: EXPECTED.workflow,
        }),
      /a workflow run with mismatched identity/u,
    )
  }
})

test('verifyGithubReleaseAssetMetadata accepts valid metadata and rejects invalid shapes', () => {
  const valid = verifyGithubReleaseAssetMetadata(
    makeValidMetadata(),
    EXPECTED.runId,
  )
  assert.deepEqual(valid, {
    id: 99,
    digest: `sha256:${'a'.repeat(64)}`,
  })

  const invalidInputs: unknown[] = [
    null,
    [],
    makeValidMetadata({ name: 'wrong-name' }),
    makeValidMetadata({ id: '99' }),
    makeValidMetadata({ id: 1.2 }),
    makeValidMetadata({ id: 0 }),
    makeValidMetadata({ expired: true }),
    makeValidMetadata({ workflow_run: null }),
    makeValidMetadata({ workflow_run: { id: EXPECTED.runId + 1 } }),
    makeValidMetadata({ size_in_bytes: '512' }),
    makeValidMetadata({ size_in_bytes: 1.5 }),
    makeValidMetadata({ size_in_bytes: 0 }),
    makeValidMetadata({
      size_in_bytes: GITHUB_RELEASE_ASSET_MAX_ARCHIVE_BYTES + 1,
    }),
    makeValidMetadata({ digest: 123 }),
    makeValidMetadata({ digest: `sha256:${'A'.repeat(64)}` }),
    makeValidMetadata({ digest: `sha512:${'a'.repeat(64)}` }),
  ]

  for (const input of invalidInputs) {
    assert.throws(
      () => verifyGithubReleaseAssetMetadata(input, EXPECTED.runId),
      /invalid artifact metadata/u,
    )
  }
})

test('githubReleaseAssetArchiveTag extracts valid tag and rejects malformed manifests', () => {
  const payload = Buffer.from('hello-release')
  const archive = makeArchive({ 'app.tgz': payload })
  assert.equal(githubReleaseAssetArchiveTag(archive, EXPECTED), EXPECTED.tag)

  assert.throws(
    () =>
      githubReleaseAssetArchiveTag(
        createZipArchive([{ name: 'app.tgz', data: payload }]),
        EXPECTED,
      ),
    /a missing or oversized manifest/u,
  )

  assert.throws(
    () =>
      githubReleaseAssetArchiveTag(
        createZipArchive([
          {
            name: GITHUB_RELEASE_ASSET_MANIFEST,
            data: Buffer.alloc(262_145, 'a'),
          },
        ]),
        EXPECTED,
      ),
    /a missing or oversized manifest/u,
  )

  assert.throws(
    () =>
      githubReleaseAssetArchiveTag(
        makeArchive({ 'app.tgz': payload }, Buffer.from('{bad-json', 'utf8')),
        EXPECTED,
      ),
    /an unreadable manifest/u,
  )

  for (const badTagManifest of [
    Buffer.from('null', 'utf8'),
    Buffer.from(JSON.stringify(makeManifest([], { tag: '' })), 'utf8'),
    Buffer.from(JSON.stringify(makeManifest([], { tag: 123 })), 'utf8'),
    Buffer.from(JSON.stringify(makeManifest([], { tag: 'v1\n2' })), 'utf8'),
    Buffer.from(JSON.stringify(makeManifest([], { tag: 'v1\r2' })), 'utf8'),
  ]) {
    assert.throws(
      () =>
        githubReleaseAssetArchiveTag(
          makeArchive({ 'app.tgz': payload }, badTagManifest),
          EXPECTED,
        ),
      /an invalid manifest tag/u,
    )
  }
})

test('parseGithubReleaseAssetArchive verifies manifest, entries, and file bytes', () => {
  const files = {
    'app.tgz': Buffer.from('binary-payload'),
    'empty.txt': Buffer.alloc(0),
  }
  const archive = makeArchive(files)
  const parsed = parseGithubReleaseAssetArchive(archive, EXPECTED)
  assert.equal(parsed.manifest.tag, EXPECTED.tag)
  assert.equal(parsed.manifest.assets.length, 2)
  assert.deepEqual(parsed.files.get('app.tgz'), files['app.tgz'])
  assert.deepEqual(parsed.files.get('empty.txt'), files['empty.txt'])

  // Duplicate archive paths after normalization.
  const dupZip = createZipArchive([
    { name: 'app.tgz', data: files['app.tgz'] },
    { name: './app.tgz', data: files['app.tgz'] },
  ])
  assert.throws(
    () => parseGithubReleaseAssetArchive(dupZip, EXPECTED),
    /duplicate archive paths/u,
  )

  // Missing and oversized manifest.
  assert.throws(
    () =>
      parseGithubReleaseAssetArchive(
        createZipArchive([{ name: 'app.tgz', data: files['app.tgz'] }]),
        EXPECTED,
      ),
    /a missing or oversized manifest/u,
  )
  assert.throws(
    () =>
      parseGithubReleaseAssetArchive(
        createZipArchive([
          {
            name: GITHUB_RELEASE_ASSET_MANIFEST,
            data: Buffer.alloc(262_145, 'b'),
          },
        ]),
        EXPECTED,
      ),
    /a missing or oversized manifest/u,
  )

  // Unreadable manifest JSON.
  assert.throws(
    () =>
      parseGithubReleaseAssetArchive(
        makeArchive(files, Buffer.from('not-json', 'utf8')),
        EXPECTED,
      ),
    /an unreadable manifest/u,
  )

  // Mismatched manifest identity fields.
  const identityFailures: Array<Record<string, unknown> | Buffer> = [
    Buffer.from('[]', 'utf8'),
    makeManifest([], { schemaVersion: 2 }),
    makeManifest([], { repository: 'other/repo' }),
    makeManifest([], { workflow: '.github/workflows/other.yml' }),
    makeManifest([], { tag: 'v9.9.9' }),
    makeManifest([], { revision: 'deadbeef' }),
    makeManifest([], { runId: 999 }),
    makeManifest([], { runAttempt: 9 }),
    makeManifest([], { assets: 'invalid' }),
    makeManifest([]),
    makeManifest(
      Array.from({ length: GITHUB_RELEASE_ASSET_MAX_ENTRIES }, (_, i) => ({
        path: `file-${i}.bin`,
        size: 0,
        sha256: sha256Hex(Buffer.alloc(0)),
      })),
    ),
  ]
  for (const badManifest of identityFailures) {
    assert.throws(
      () =>
        parseGithubReleaseAssetArchive(
          makeArchive(files, badManifest),
          EXPECTED,
        ),
      /a manifest with mismatched release identity/u,
    )
  }

  // Invalid or duplicate asset declarations.
  const data = files['app.tgz']
  const hash = sha256Hex(data)
  const invalidAssetDecls: unknown[][] = [
    [null],
    [{ path: '', size: 1, sha256: hash }],
    [{ path: 'a'.repeat(241), size: 1, sha256: hash }],
    [{ path: './app.tgz', size: data.length, sha256: hash }],
    [{ path: '/app.tgz', size: data.length, sha256: hash }],
    [{ path: 'sub/app.tgz', size: data.length, sha256: hash }],
    [{ path: '..', size: data.length, sha256: hash }],
    [{ path: GITHUB_RELEASE_ASSET_MANIFEST, size: data.length, sha256: hash }],
    [{ path: 'app\ntgz', size: data.length, sha256: hash }],
    [{ path: 'app.tgz', size: '14', sha256: hash }],
    [{ path: 'app.tgz', size: 1.5, sha256: hash }],
    [{ path: 'app.tgz', size: -1, sha256: hash }],
    [
      {
        path: 'app.tgz',
        size: GITHUB_RELEASE_ASSET_MAX_ENTRY_BYTES + 1,
        sha256: hash,
      },
    ],
    [{ path: 'app.tgz', size: data.length, sha256: 123 }],
    [{ path: 'app.tgz', size: data.length, sha256: 'bad-sha' }],
    [
      { path: 'app.tgz', size: data.length, sha256: hash },
      { path: 'app.tgz', size: data.length, sha256: hash },
    ],
  ]
  for (const assets of invalidAssetDecls) {
    assert.throws(
      () =>
        parseGithubReleaseAssetArchive(
          makeArchive({ 'app.tgz': data }, makeManifest([], { assets })),
          EXPECTED,
        ),
      /an invalid or duplicate asset declaration/u,
    )
  }

  // Missing bytes, wrong size, and wrong hash.
  assert.throws(
    () =>
      parseGithubReleaseAssetArchive(
        makeArchive(
          { 'app.tgz': data },
          makeManifest([
            { path: 'missing.tgz', size: data.length, sha256: hash },
          ]),
        ),
        EXPECTED,
      ),
    /bytes that do not match 'missing\.tgz'/u,
  )
  assert.throws(
    () =>
      parseGithubReleaseAssetArchive(
        makeArchive(
          { 'app.tgz': data },
          makeManifest([
            { path: 'app.tgz', size: data.length + 1, sha256: hash },
          ]),
        ),
        EXPECTED,
      ),
    /bytes that do not match 'app\.tgz'/u,
  )
  assert.throws(
    () =>
      parseGithubReleaseAssetArchive(
        makeArchive(
          { 'app.tgz': data },
          makeManifest([
            { path: 'app.tgz', size: data.length, sha256: '0'.repeat(64) },
          ]),
        ),
        EXPECTED,
      ),
    /bytes that do not match 'app\.tgz'/u,
  )

  // Extra archive file absent from manifest.
  assert.throws(
    () =>
      parseGithubReleaseAssetArchive(
        makeArchive(
          { 'app.tgz': data, 'extra.txt': Buffer.from('extra') },
          makeManifest([{ path: 'app.tgz', size: data.length, sha256: hash }]),
        ),
        EXPECTED,
      ),
    /archive files absent from the manifest/u,
  )
})

test('stageGithubReleaseAssets and writeGithubReleaseAssetFiles round-trip files', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-protocol-stage-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const srcA = path.join(dir, 'src-a')
  const srcB = path.join(dir, 'src-b')
  mkdirSync(srcA, { recursive: true })
  mkdirSync(srcB, { recursive: true })

  const binPath = path.join(srcA, 'tool.bin')
  writeFileSync(binPath, Buffer.from('#!/bin/sh\necho hi\n'))
  chmodSync(binPath, 0o755)

  const dupPath = path.join(srcB, 'tool.bin')
  writeFileSync(dupPath, Buffer.from('dup'))

  const manifestFile = path.join(srcA, GITHUB_RELEASE_ASSET_MANIFEST)
  writeFileSync(manifestFile, '{}')

  assert.throws(
    () =>
      stageGithubReleaseAssets({
        assets: [],
        destination: path.join(dir, 'empty-dest'),
        repository: EXPECTED.repository,
        workflow: `.github/workflows/${EXPECTED.workflow}`,
        tag: EXPECTED.tag,
        sha: EXPECTED.sha,
        runId: EXPECTED.runId,
        runAttempt: EXPECTED.runAttempt,
      }),
    /an empty producer asset list/u,
  )

  for (const badSource of [srcA, manifestFile]) {
    assert.throws(
      () =>
        stageGithubReleaseAssets({
          assets: [badSource],
          destination: path.join(dir, `bad-${crypto.randomUUID()}`),
          repository: EXPECTED.repository,
          workflow: `.github/workflows/${EXPECTED.workflow}`,
          tag: EXPECTED.tag,
          sha: EXPECTED.sha,
          runId: EXPECTED.runId,
          runAttempt: EXPECTED.runAttempt,
        }),
      /an invalid producer path/u,
    )
  }

  assert.throws(
    () =>
      stageGithubReleaseAssets({
        assets: [binPath, dupPath],
        destination: path.join(dir, 'dup-dest'),
        repository: EXPECTED.repository,
        workflow: `.github/workflows/${EXPECTED.workflow}`,
        tag: EXPECTED.tag,
        sha: EXPECTED.sha,
        runId: EXPECTED.runId,
        runAttempt: EXPECTED.runAttempt,
      }),
    /an invalid producer path/u,
  )

  const stagedDir = path.join(dir, 'staged')
  const manifest = stageGithubReleaseAssets({
    assets: [binPath],
    destination: stagedDir,
    repository: EXPECTED.repository,
    workflow: `.github/workflows/${EXPECTED.workflow}`,
    tag: EXPECTED.tag,
    sha: EXPECTED.sha,
    runId: EXPECTED.runId,
    runAttempt: EXPECTED.runAttempt,
  })
  assert.equal(manifest.assets.length, 1)
  assert.equal(
    JSON.parse(
      readFileSync(path.join(stagedDir, GITHUB_RELEASE_ASSET_MANIFEST), 'utf8'),
    ).tag,
    EXPECTED.tag,
  )
  assert.equal(
    statSync(path.join(stagedDir, 'tool.bin')).mode & 0o111,
    statSync(binPath).mode & 0o111,
  )

  // Write verified asset files and cover missing file error.
  const outDir = path.join(dir, 'consumed')
  const written = writeGithubReleaseAssetFiles({
    destination: outDir,
    files: new Map([['tool.bin', readFileSync(binPath)]]),
    manifest,
  })
  assert.deepEqual(written, [path.join(outDir, 'tool.bin')])
  assert.equal(
    readFileSync(path.join(outDir, 'tool.bin'), 'utf8'),
    '#!/bin/sh\necho hi\n',
  )

  const badManifest: GithubReleaseAssetManifest = {
    ...manifest,
    assets: [{ path: 'absent.bin', size: 1, sha256: '0'.repeat(64) }],
  }
  assert.throws(
    () =>
      writeGithubReleaseAssetFiles({
        destination: path.join(dir, 'missing-out'),
        files: new Map(),
        manifest: badManifest,
      }),
    /a missing verified file 'absent\.bin'/u,
  )
})
