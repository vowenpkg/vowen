import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { reserveNpmRelease } from '../../../../../.vowen/scripts/registry/npm/reserve-release.mts'
import type { NpmWorkspaceLayout } from '../../../../../.vowen/scripts/registry/npm/workspace.mts'
import type { ReleaseSubject } from '../../../../../.vowen/scripts/release/subject.mts'

function createSingleSubject(
  root: string,
  name = '@vowen/test-pkg',
  version = '1.2.3',
): ReleaseSubject {
  const manifestPath = path.join(root, 'package.json')
  writeFileSync(manifestPath, JSON.stringify({ name, version }))
  return {
    name,
    version,
    dir: root,
    rootPath: root,
    manifestPath,
    relManifestPath: 'package.json',
    readmePath: path.join(root, 'README.md'),
    repository: 'https://github.com/vowen/vowen',
  } as ReleaseSubject
}

function createSingleLayout(
  root: string,
  name = '@vowen/test-pkg',
  version = '1.2.3',
): NpmWorkspaceLayout {
  const subject = createSingleSubject(root, name, version)
  return {
    kind: 'single',
    main: undefined,
    packages: [],
    repository: subject.repository,
    rootPath: root,
    subject,
    versionSource: {
      name,
      relManifestPath: 'package.json',
      version,
    },
  }
}

function createMultiLayout(
  root: string,
  specs: ReadonlyArray<{ name: string; version: string }>,
  anchorVersion = specs[0]!.version,
): NpmWorkspaceLayout {
  const packages = specs.map((spec, index) => {
    const dir = path.join(root, 'packages', `pkg-${index}`)
    mkdirSync(dir, { recursive: true })
    const manifestPath = path.join(dir, 'package.json')
    const manifest = { name: spec.name, version: spec.version }
    writeFileSync(manifestPath, JSON.stringify(manifest))
    return {
      dir,
      generatorPath: undefined,
      manifest,
      manifestPath,
      name: spec.name,
      platform: false,
      platformOwner: undefined,
      relDir: `packages/pkg-${index}`,
      relManifestPath: `packages/pkg-${index}/package.json`,
      version: spec.version,
    }
  })
  return {
    kind: 'multi',
    main: packages[0],
    packages,
    repository: 'https://github.com/vowen/vowen',
    rootPath: root,
    subject: undefined,
    versionSource: {
      name: packages[0]!.name,
      relManifestPath: packages[0]!.relManifestPath,
      version: anchorVersion,
    },
  }
}

test('reserveNpmRelease reserves, packs, verifies, and cleans up a single-package layout', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-reserve-single-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const commit = 'a'.repeat(40)
  const layout = createSingleLayout(dir)
  const packedFile = path.join(dir, 'vowen-test-pkg-1.2.3.tgz')
  writeFileSync(packedFile, 'tgz-content')

  const asserted: unknown[] = []
  const reserved: unknown[] = []
  const tagged: unknown[] = []
  const verified: unknown[] = []

  const release = await reserveNpmRelease(commit, {
    resolveLayout: () => layout,
    assertRecord: async input => {
      asserted.push(input)
    },
    ensureRecord: async input => {
      reserved.push(input)
    },
    ensureReleaseTag: async (source, opts) => {
      tagged.push({ source, opts })
      return true
    },
    packTarball: async () => packedFile,
    verifyPayload: async input => {
      verified.push(input)
      return true
    },
  })

  const copiedTarball = release.tarballs.get('@vowen/test-pkg')
  assert.ok(copiedTarball)
  assert.ok(existsSync(copiedTarball))
  assert.deepEqual(asserted, [
    {
      registry: 'npm',
      name: '@vowen/test-pkg',
      version: '1.2.3',
      sourceSha: commit,
    },
  ])
  assert.deepEqual(reserved, [
    {
      registry: 'npm',
      name: '@vowen/test-pkg',
      version: '1.2.3',
      sourceSha: commit,
    },
  ])
  assert.deepEqual(tagged, [{ source: layout.versionSource, opts: { commit } }])
  assert.equal(verified.length, 1)

  release.cleanup()
  assert.equal(existsSync(path.dirname(copiedTarball)), false)
})

test('reserveNpmRelease handles multi-package layouts and rejects workspace validation failure', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-reserve-multi-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const commit = 'b'.repeat(40)
  const layout = createMultiLayout(dir, [
    { name: '@vowen/pkg-a', version: '2.0.0' },
    { name: '@vowen/pkg-b', version: '2.0.0' },
  ])
  const tarballA = path.join(dir, 'vowen-pkg-a-2.0.0.tgz')
  const tarballB = path.join(dir, 'vowen-pkg-b-2.0.0.tgz')
  writeFileSync(tarballA, 'a')
  writeFileSync(tarballB, 'b')

  const release = await reserveNpmRelease(commit, {
    resolveLayout: () => layout,
    assertRecord: async () => {},
    ensureRecord: async () => {},
    ensureReleaseTag: async () => true,
    packTarball: async name => (name === '@vowen/pkg-a' ? tarballA : tarballB),
    verifyPayload: async () => true,
  })
  t.after(() => release.cleanup())

  assert.equal(release.tarballs.size, 2)
  assert.ok(release.tarballs.has('@vowen/pkg-a'))
  assert.ok(release.tarballs.has('@vowen/pkg-b'))

  const driftedDir = path.join(dir, 'drifted')
  mkdirSync(driftedDir, { recursive: true })
  const driftedLayout = createMultiLayout(
    driftedDir,
    [
      { name: '@vowen/pkg-a', version: '2.0.0' },
      { name: '@vowen/pkg-b', version: '1.9.9' },
    ],
    '2.0.0',
  )
  const previousExitCode = process.exitCode
  t.after(() => {
    process.exitCode = previousExitCode
  })

  await assert.rejects(
    () =>
      reserveNpmRelease(commit, {
        resolveLayout: () => driftedLayout,
      }),
    /Release workspace validation failed before packing/u,
  )
})

test('reserveNpmRelease cleans up temp directory when tagging, packing, collision, or verification fails', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-reserve-fail-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const commit = 'c'.repeat(40)
  const singleLayout = createSingleLayout(dir)
  const packedFile = path.join(dir, 'same-name.tgz')
  writeFileSync(packedFile, 'tgz')

  await assert.rejects(
    () =>
      reserveNpmRelease(commit, {
        resolveLayout: () => singleLayout,
        assertRecord: async () => {},
        ensureRecord: async () => {},
        ensureReleaseTag: async () => false,
      }),
    /Release tag failed for 1\.2\.3/u,
  )

  await assert.rejects(
    () =>
      reserveNpmRelease(commit, {
        resolveLayout: () => singleLayout,
        assertRecord: async () => {},
        ensureRecord: async () => {},
        ensureReleaseTag: async () => true,
        packTarball: async () => undefined,
      }),
    /Release pack failed for @vowen\/test-pkg@1\.2\.3/u,
  )

  await assert.rejects(
    () =>
      reserveNpmRelease(commit, {
        resolveLayout: () => singleLayout,
        assertRecord: async () => {},
        ensureRecord: async () => {},
        ensureReleaseTag: async () => true,
        packTarball: async () => packedFile,
        verifyPayload: async () => false,
      }),
    /Release payload validation failed for @vowen\/test-pkg@1\.2\.3/u,
  )

  const multiDir = path.join(dir, 'multi')
  mkdirSync(multiDir, { recursive: true })
  const multiLayout = createMultiLayout(multiDir, [
    { name: '@vowen/one', version: '1.2.3' },
    { name: '@vowen/two', version: '1.2.3' },
  ])

  await assert.rejects(
    () =>
      reserveNpmRelease(commit, {
        resolveLayout: () => multiLayout,
        assertRecord: async () => {},
        ensureRecord: async () => {},
        ensureReleaseTag: async () => true,
        packTarball: async () => packedFile,
        verifyPayload: async () => true,
      }),
    /Release asset collision for @vowen\/two@1\.2\.3/u,
  )
})
