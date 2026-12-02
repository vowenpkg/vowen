import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { hashTarball } from '../../../../../../.vowen/scripts/lib/verify-release-hashes.mts'
import { StageListAuthError } from '../../../../../../.vowen/scripts/registry/npm/shared.mts'
import {
  runVerifyStage,
  verifyAgainstRegistry,
} from '../../../../../../.vowen/scripts/release/pipeline/release-runners/verify.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-verify-runner-'))
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

function makeTempPkg(
  t: test.TestContext,
  pkg: Record<string, unknown> = { name: '@vowen/sample', version: '1.0.0' },
): string {
  const dir = makeTempDir(t)
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg))
  return dir
}

function buildTarball(
  t: test.TestContext,
  filename: string,
  pkgJson: Record<string, unknown>,
  extraFiles: Record<string, string | Buffer> = {},
): string {
  const work = makeTempDir(t)
  const packageDir = path.join(work, 'package')
  mkdirSync(packageDir, { recursive: true })
  writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify(pkgJson))
  for (const [relPath, content] of Object.entries(extraFiles)) {
    const absPath = path.join(packageDir, relPath)
    mkdirSync(path.dirname(absPath), { recursive: true })
    writeFileSync(absPath, content)
  }
  const tgzPath = path.join(work, filename)
  execFileSync('tar', ['-czf', tgzPath, '-C', work, 'package'])
  return tgzPath
}

function makeMultiWorkspace(
  t: test.TestContext,
  options: {
    mainManifest: Record<string, unknown>
    mainName: string
    version: string
    withPlatform?: boolean | undefined
  },
): string {
  const root = makeTempPkg(t, {
    name: '@vowen/workspace-root',
    private: true,
  })
  writeFileSync(
    path.join(root, 'pnpm-workspace.yaml'),
    'packages:\n  - packages/*\n',
  )
  const mainDir = path.join(root, 'packages', 'main')
  mkdirSync(mainDir, { recursive: true })
  writeFileSync(
    path.join(mainDir, 'package.json'),
    JSON.stringify({
      name: options.mainName,
      version: options.version,
      ...options.mainManifest,
    }),
  )
  if (options.withPlatform) {
    mkdirSync(path.join(mainDir, 'scripts'), { recursive: true })
    writeFileSync(
      path.join(mainDir, 'scripts', 'make-npm-dirs.mts'),
      '// generator\n',
    )
    const platDir = path.join(mainDir, 'npm', 'darwin-arm64')
    mkdirSync(platDir, { recursive: true })
    writeFileSync(
      path.join(platDir, 'package.json'),
      JSON.stringify({
        files: ['addon.node'],
        name: `${options.mainName}-darwin-arm64`,
        version: options.version,
      }),
    )
  }
  return root
}

test('runVerifyStage handles dry-run and rethrows non-auth listStaged errors', async t => {
  const cwd = makeTempPkg(t)
  const dry = await runVerifyStage({
    cwd,
    dryRun: true,
    targetVersion: '1.0.0',
  })
  assert.deepEqual(dry, {
    detail: '[dry-run] nothing staged under dry-run; verify has no subject',
    status: 'deferred',
  })

  await assert.rejects(
    () =>
      runVerifyStage({
        cwd,
        deps: {
          listStaged: async () => {
            throw new Error('unexpected io error')
          },
        },
        dryRun: false,
        targetVersion: '1.0.0',
      }),
    /unexpected io error/,
  )
})

test('runVerifyStage handles StageListAuthError fallback across match, mismatch, and not-live', async t => {
  const cwd = makeTempPkg(t)
  const tgz = buildTarball(t, 'vowen-sample-1.0.0.tgz', {
    name: '@vowen/sample',
    version: '1.0.0',
  })
  const digest = hashTarball(tgz)

  // 1. not-live -> blocked with human gate instructions
  const blocked = await runVerifyStage({
    cwd,
    deps: {
      fetchRegistryDist: async () => ({}),
      listStaged: async () => {
        throw new StageListAuthError('401 unauthorized')
      },
    },
    dryRun: false,
    targetVersion: '1.0.0',
  })
  assert.equal(blocked.status, 'blocked')
  assert.match(blocked.detail, /UNAUTHENTICATED/)
  assert.match(blocked.detail, /401 unauthorized/)

  // 2. mismatch -> failed
  const mismatch = await runVerifyStage({
    cwd,
    deps: {
      fetchRegistryDist: async () => ({
        '1.0.0': { shasum: 'deadbeef' },
      }),
      listStaged: async () => {
        throw new StageListAuthError('401')
      },
      packTarball: async () => undefined,
    },
    dryRun: false,
    targetVersion: '1.0.0',
  })
  assert.equal(mismatch.status, 'failed')
  assert.match(mismatch.detail, /registry-truth verify FAILED/)

  // 3. match -> passed with stashed releaseChecksums
  const matched = await runVerifyStage({
    cwd,
    deps: {
      fetchRegistryDist: async () => ({
        '1.0.0': { shasum: digest.shasum },
      }),
      listStaged: async () => {
        throw new StageListAuthError('401')
      },
      packTarball: async () => tgz,
    },
    dryRun: false,
    targetVersion: '1.0.0',
  })
  assert.equal(matched.status, 'passed')
  assert.match(
    matched.detail,
    /verified from PUBLIC registry reads \(no npm auth needed\)/,
  )
  assert.deepEqual(matched.releaseChecksums, {
    sha1: digest.shasum,
    sha512: digest.integrity.replace(/^sha512-/, ''),
    tarballName: 'vowen-sample-1.0.0.tgz',
    version: '1.0.0',
  })
})

test('runVerifyStage handles missing staged entry (out-of-band public vs genuinely unstaged)', async t => {
  const cwd = makeTempPkg(t)

  const alreadyPublic = await runVerifyStage({
    cwd,
    deps: {
      fetchRegistryDist: async () => ({
        '1.0.0': { shasum: 'abc' },
      }),
      listStaged: async () => [],
    },
    dryRun: false,
    targetVersion: '1.0.0',
  })
  assert.equal(alreadyPublic.status, 'passed')
  assert.match(alreadyPublic.detail, /already public/)

  const unstagedOne = await runVerifyStage({
    cwd,
    deps: {
      fetchRegistryDist: async () => ({}),
      identityFor: async () => ({
        currentUser: 'wrong-user',
        ok: false,
        read: { kind: 'known', names: ['maintainer'] },
      }),
      listStaged: async () => [
        { name: '@vowen/other', stageId: 'id-other', version: '1.0.0' },
      ],
    },
    dryRun: false,
    targetVersion: '1.0.0',
  })
  assert.equal(unstagedOne.status, 'failed')
  assert.match(unstagedOne.detail, /1 entry total/)
  assert.match(unstagedOne.detail, /wrong-user/)

  const unstagedZero = await runVerifyStage({
    cwd,
    deps: {
      fetchRegistryDist: async () => ({}),
      identityFor: async () => ({
        currentUser: undefined,
        ok: false,
        read: { kind: 'unpublished' },
      }),
      listStaged: async () => [],
    },
    dryRun: false,
    targetVersion: '1.0.0',
  })
  assert.equal(unstagedZero.status, 'failed')
  assert.match(unstagedZero.detail, /0 entries total/)
})

test('runVerifyStage verifies staged entry, handles verifyEntry failure, and resolves tarball from cwd or packTarball', async t => {
  const cwd = makeTempPkg(t)
  const entry = {
    name: '@vowen/sample',
    stageId: 'stage-uuid-1',
    version: '1.0.0',
  }

  // 1. verifyEntry returns false
  const badEntry = await runVerifyStage({
    cwd,
    deps: {
      listStaged: async () => [entry],
      verifyEntry: async () => false,
    },
    dryRun: false,
    targetVersion: '1.0.0',
  })
  assert.equal(badEntry.status, 'failed')
  assert.match(badEntry.detail, /pre-approve verify FAILED/)
  assert.match(badEntry.detail, /stage reject stage-uuid-1/)

  // 2. verifyEntry passes, no tarball in cwd and packTarball returns undefined
  const missingTarball = await runVerifyStage({
    cwd,
    deps: {
      listStaged: async () => [entry],
      packTarball: async () => undefined,
      verifyEntry: async () => true,
    },
    dryRun: false,
    targetVersion: '1.0.0',
  })
  assert.equal(missingTarball.status, 'failed')
  assert.match(missingTarball.detail, /no tarball to checksum/)

  // 3. verifyEntry passes, fallback packTarball supplies tarball
  const packedTgz = buildTarball(t, 'vowen-sample-1.0.0.tgz', {
    name: '@vowen/sample',
    version: '1.0.0',
  })
  const packedDigest = hashTarball(packedTgz)
  const viaRepack = await runVerifyStage({
    cwd,
    deps: {
      listStaged: async () => [entry],
      packTarball: async () => packedTgz,
      verifyEntry: async () => true,
    },
    dryRun: false,
    targetVersion: '1.0.0',
  })
  assert.equal(viaRepack.status, 'passed')
  assert.equal(viaRepack.stageId, 'stage-uuid-1')
  assert.deepEqual(viaRepack.releaseChecksums, {
    sha1: packedDigest.shasum,
    sha512: packedDigest.integrity.replace(/^sha512-/, ''),
    tarballName: 'vowen-sample-1.0.0.tgz',
    version: '1.0.0',
  })

  // 4. verifyEntry passes, tarball already exists in cwd -> packTarball not called
  const cwdTarballPath = path.join(cwd, 'vowen-sample-1.0.0.tgz')
  writeFileSync(cwdTarballPath, 'tarball-bytes')
  const cwdDigest = hashTarball(cwdTarballPath)
  let packCalled = false
  const viaCwd = await runVerifyStage({
    cwd,
    deps: {
      listStaged: async () => [entry],
      packTarball: async () => {
        packCalled = true
        return undefined
      },
      verifyEntry: async () => true,
    },
    dryRun: false,
    targetVersion: '1.0.0',
  })
  assert.equal(packCalled, false)
  assert.equal(viaCwd.status, 'passed')
  assert.equal(viaCwd.releaseChecksums?.sha1, cwdDigest.shasum)
})

test('verifyAgainstRegistry validates version, dist digests, and single-package repack/content comparisons', async t => {
  const cwd = makeTempPkg(t, { name: '@vowen/sample', version: '0.9.0' })

  // Version mismatch in package.json
  const versionMismatch = await verifyAgainstRegistry({
    cwd,
    deps: {
      fetchRegistryDist: async () => ({ '1.0.0': { shasum: 'abc' } }),
    },
    targetVersion: '1.0.0',
  })
  assert.equal(versionMismatch.status, 'mismatch')
  assert.match(
    versionMismatch.detail,
    /package\.json reads 0\.9\.0, not 1\.0\.0/,
  )

  // Update package.json to targetVersion
  writeFileSync(
    path.join(cwd, 'package.json'),
    JSON.stringify({ name: '@vowen/sample', version: '1.0.0' }),
  )

  // Packument exposes neither shasum nor integrity
  const noDigest = await verifyAgainstRegistry({
    cwd,
    deps: {
      fetchRegistryDist: async () => ({ '1.0.0': {} }),
    },
    targetVersion: '1.0.0',
  })
  assert.equal(noDigest.status, 'mismatch')
  assert.match(noDigest.detail, /exposes no dist\.shasum\/integrity/)

  const localTgz = buildTarball(t, 'vowen-sample-1.0.0.tgz', {
    name: '@vowen/sample',
    version: '1.0.0',
  })
  const digest = hashTarball(localTgz)

  // Match via integrity when shasum is omitted
  const integrityMatch = await verifyAgainstRegistry({
    cwd,
    deps: {
      fetchRegistryDist: async () => ({
        '1.0.0': { integrity: digest.integrity },
      }),
      packTarball: async () => localTgz,
    },
    targetVersion: '1.0.0',
  })
  assert.equal(integrityMatch.status, 'match')
  assert.match(integrityMatch.detail, /matches the packument dist digest/)

  // Digest mismatch + downloadRegistryTarball returns undefined (with integrity only)
  const downloadMissing = await verifyAgainstRegistry({
    cwd,
    deps: {
      downloadRegistryTarball: async () => undefined,
      fetchRegistryDist: async () => ({
        '1.0.0': { integrity: 'sha512-other' },
      }),
      packTarball: async () => localTgz,
    },
    targetVersion: '1.0.0',
  })
  assert.equal(downloadMissing.status, 'mismatch')
  assert.match(
    downloadMissing.detail,
    /published tarball could not be downloaded for a content compare/,
  )

  // Digest mismatch + compareTarballContents reports divergent contents
  const publishedTgz = buildTarball(
    t,
    'published.tgz',
    { name: '@vowen/sample', version: '1.0.0' },
    { 'index.js': 'console.log(1)\n' },
  )
  const contentMismatch = await verifyAgainstRegistry({
    cwd,
    deps: {
      compareTarballContents: async () => ({
        detail: 'index.js differs',
        equal: false,
      }),
      downloadRegistryTarball: async () => publishedTgz,
      fetchRegistryDist: async () => ({
        '1.0.0': { integrity: 'sha512-other' },
      }),
      packTarball: async () => localTgz,
    },
    targetVersion: '1.0.0',
  })
  assert.equal(contentMismatch.status, 'mismatch')
  assert.match(
    contentMismatch.detail,
    /published contents DIVERGE from the local re-pack: index\.js differs/,
  )

  // Digest mismatch + compareTarballContents reports identical extracted contents
  const contentMatch = await verifyAgainstRegistry({
    cwd,
    deps: {
      compareTarballContents: async () => ({
        detail: '1 file identical',
        equal: true,
      }),
      downloadRegistryTarball: async () => publishedTgz,
      fetchRegistryDist: async () => ({
        '1.0.0': { shasum: '0000' },
      }),
      packTarball: async () => localTgz,
    },
    targetVersion: '1.0.0',
  })
  assert.equal(contentMatch.status, 'match')
  assert.match(contentMatch.detail, /only the gzip envelope differs/)
})

test('verifyAgainstRegistry routes multi-workspace machine-built vs non-machine-built members', async t => {
  // 1. Multi-workspace whose main member is NOT machine-built uses compareRepackToRegistry.
  const plainMulti = makeMultiWorkspace(t, {
    mainManifest: { files: ['index.js'] },
    mainName: '@vowen/plain-main',
    version: '1.0.0',
  })
  const plainTgz = buildTarball(t, 'vowen-plain-main-1.0.0.tgz', {
    name: '@vowen/plain-main',
    version: '1.0.0',
  })
  const plainDigest = hashTarball(plainTgz)
  const plainOutcome = await verifyAgainstRegistry({
    cwd: plainMulti,
    deps: {
      fetchRegistryDist: async () => ({
        '1.0.0': { shasum: plainDigest.shasum },
      }),
      packTarball: async () => plainTgz,
    },
    targetVersion: '1.0.0',
  })
  assert.equal(plainOutcome.status, 'match')
  assert.match(plainOutcome.detail, /matches the packument dist digest/)

  // 2. Multi-workspace whose main member has a machine-built (.node) payload verifies structurally.
  const nativeMulti = makeMultiWorkspace(t, {
    mainManifest: { files: ['dist/addon.node'] },
    mainName: '@vowen/native-main',
    version: '2.0.0',
    withPlatform: true,
  })

  // 2a. Download fails
  const dlFail = await verifyAgainstRegistry({
    cwd: nativeMulti,
    deps: {
      downloadRegistryTarball: async () => undefined,
      fetchRegistryDist: async () => ({
        '2.0.0': { shasum: 'unused' },
      }),
    },
    targetVersion: '2.0.0',
  })
  assert.equal(dlFail.status, 'mismatch')
  assert.match(
    dlFail.detail,
    /could not be downloaded for the structural verify/,
  )

  // 2b. Tarball downloaded, but hollow (missing dist/addon.node)
  const hollowTgz = buildTarball(t, 'vowen-native-main-2.0.0.tgz', {
    name: '@vowen/native-main',
    version: '2.0.0',
  })
  const hollowOutcome = await verifyAgainstRegistry({
    cwd: nativeMulti,
    deps: {
      downloadRegistryTarball: async () => hollowTgz,
      fetchRegistryDist: async () => ({
        '2.0.0': { shasum: 'unused' },
      }),
    },
    targetVersion: '2.0.0',
  })
  assert.equal(hollowOutcome.status, 'mismatch')
  assert.match(hollowOutcome.detail, /failed the structural payload verify/)

  // 2c. Tarball downloaded with non-empty dist/addon.node -> match
  const validTgz = buildTarball(
    t,
    'vowen-native-main-2.0.0.tgz',
    { name: '@vowen/native-main', version: '2.0.0' },
    { 'dist/addon.node': Buffer.from('binary-payload') },
  )
  const validDigest = hashTarball(validTgz)
  const validOutcome = await verifyAgainstRegistry({
    cwd: nativeMulti,
    deps: {
      downloadRegistryTarball: async () => validTgz,
      fetchRegistryDist: async () => ({
        '2.0.0': { shasum: 'unused' },
      }),
    },
    targetVersion: '2.0.0',
  })
  assert.equal(validOutcome.status, 'match')
  assert.match(
    validOutcome.detail,
    /machine-built payload verified structurally/,
  )
  if (validOutcome.status === 'match') {
    assert.deepEqual(validOutcome.releaseChecksums, {
      sha1: validDigest.shasum,
      sha512: validDigest.integrity.replace(/^sha512-/, ''),
      tarballName: 'vowen-native-main-2.0.0.tgz',
      version: '2.0.0',
    })
  }
})
