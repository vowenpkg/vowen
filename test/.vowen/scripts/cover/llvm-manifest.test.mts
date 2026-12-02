import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  createLlvmCoverageManifest,
  parseLlvmCoverageManifest,
  verifyLlvmCoverageManifest,
} from '../../../../.vowen/scripts/cover/llvm-manifest.mts'

function makeFixture(t: test.TestContext) {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-llvm-manifest-')),
  )
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  const profileDir = path.join(dir, 'profiles')
  const outsideDir = path.join(dir, 'outside')
  mkdirSync(profileDir)
  mkdirSync(outsideDir)
  const objectA = path.join(dir, 'app.o')
  const sourceA = path.join(dir, 'app.cc')
  writeFileSync(objectA, 'object-bytes-a', 'utf8')
  writeFileSync(sourceA, 'int main() { return 0; }\n', 'utf8')
  return { dir, profileDir, outsideDir, objectA, sourceA }
}

test('createLlvmCoverageManifest records realpaths and sha256 digests', t => {
  const { profileDir, objectA, sourceA } = makeFixture(t)
  const manifest = createLlvmCoverageManifest({
    toolchainVersion: '19.1.7',
    profileDirectory: profileDir,
    objects: [objectA],
    sources: [sourceA],
  })

  assert.equal(manifest.version, 1)
  assert.equal(manifest.toolchainVersion, '19.1.7')
  assert.equal(manifest.profileDirectory, profileDir)
  assert.equal(manifest.objects.length, 1)
  assert.equal(manifest.sources.length, 1)
  assert.equal(manifest.objects[0]?.path, objectA)
  assert.match(manifest.objects[0]?.sha256 ?? '', /^[a-f0-9]{64}$/)
  assert.equal(manifest.sources[0]?.path, sourceA)
  assert.match(manifest.sources[0]?.sha256 ?? '', /^[a-f0-9]{64}$/)
})

test('createLlvmCoverageManifest rejects non-empty profile dir and empty or duplicate inputs', t => {
  const { dir, profileDir, objectA, sourceA } = makeFixture(t)

  assert.throws(
    () =>
      createLlvmCoverageManifest({
        toolchainVersion: '19.1.7',
        profileDirectory: profileDir,
        objects: [],
        sources: [sourceA],
      }),
    /requires a nonempty, unique input inventory/,
  )

  const linkObj = path.join(dir, 'app-link.o')
  symlinkSync(objectA, linkObj)
  assert.throws(
    () =>
      createLlvmCoverageManifest({
        toolchainVersion: '19.1.7',
        profileDirectory: profileDir,
        objects: [objectA, linkObj],
        sources: [sourceA],
      }),
    /requires a nonempty, unique input inventory/,
  )

  writeFileSync(path.join(profileDir, 'stale.profraw'), 'stale', 'utf8')
  assert.throws(
    () =>
      createLlvmCoverageManifest({
        toolchainVersion: '19.1.7',
        profileDirectory: profileDir,
        objects: [objectA],
        sources: [sourceA],
      }),
    /profile directory is not empty during preparation/,
  )
})

test('parseLlvmCoverageManifest accepts valid JSON and rejects malformed manifests', t => {
  const { profileDir, objectA, sourceA } = makeFixture(t)
  const created = createLlvmCoverageManifest({
    toolchainVersion: '19.1.7',
    profileDirectory: profileDir,
    objects: [objectA],
    sources: [sourceA],
  })

  const serialized = JSON.stringify(created)
  assert.deepEqual(
    parseLlvmCoverageManifest(serialized),
    JSON.parse(serialized),
  )

  assert.throws(() => parseLlvmCoverageManifest('{not-json'), SyntaxError)

  const invalidCases: unknown[] = [
    null,
    [],
    { ...created, version: 2 },
    { ...created, toolchainVersion: 123 },
    { ...created, profileDirectory: 'relative/dir' },
    { ...created, objects: [] },
    {
      ...created,
      sources: [{ path: 'rel.cc', sha256: created.sources[0]!.sha256 }],
    },
    { ...created, objects: [{ path: objectA, sha256: 'bad-hash' }] },
    { ...created, sources: ['not-an-object'] },
  ]
  for (const invalid of invalidCases) {
    assert.throws(
      () => parseLlvmCoverageManifest(JSON.stringify(invalid)),
      /preparation manifest is invalid/,
    )
  }
})

test('verifyLlvmCoverageManifest validates toolchain, inputs, and profile location', t => {
  const { dir, profileDir, outsideDir, objectA, sourceA } = makeFixture(t)
  const manifest = createLlvmCoverageManifest({
    toolchainVersion: '19.1.7',
    profileDirectory: profileDir,
    objects: [objectA],
    sources: [sourceA],
  })
  const prof = path.join(profileDir, 'run.profraw')
  writeFileSync(prof, 'profile-bytes', 'utf8')

  verifyLlvmCoverageManifest({
    manifest,
    toolchainVersion: '19.1.7',
    objects: [objectA],
    sources: [sourceA],
    profiles: [prof],
  })

  assert.throws(
    () =>
      verifyLlvmCoverageManifest({
        manifest,
        toolchainVersion: '19.1.8',
        objects: [objectA],
        sources: [sourceA],
        profiles: [prof],
      }),
    /toolchain changed after preparation/,
  )

  const outsideProf = path.join(outsideDir, 'run.profraw')
  writeFileSync(outsideProf, 'profile-bytes', 'utf8')
  assert.throws(
    () =>
      verifyLlvmCoverageManifest({
        manifest,
        toolchainVersion: '19.1.7',
        objects: [objectA],
        sources: [sourceA],
        profiles: [outsideProf],
      }),
    /profile is outside the prepared directory/,
  )

  // Duplicate manifest entry causes prepared.size !== manifest.objects.length
  const dupManifest = {
    ...manifest,
    objects: [manifest.objects[0]!, manifest.objects[0]!],
  }
  const objectB = path.join(dir, 'other.o')
  writeFileSync(objectB, 'object-bytes-b', 'utf8')
  assert.throws(
    () =>
      verifyLlvmCoverageManifest({
        manifest: dupManifest,
        toolchainVersion: '19.1.7',
        objects: [objectA, objectB],
        sources: [sourceA],
        profiles: [prof],
      }),
    /LLVM coverage objects changed after preparation/,
  )

  // Mutated source content changes sha256
  writeFileSync(sourceA, 'int main() { return 1; }\n', 'utf8')
  assert.throws(
    () =>
      verifyLlvmCoverageManifest({
        manifest,
        toolchainVersion: '19.1.7',
        objects: [objectA],
        sources: [sourceA],
        profiles: [prof],
      }),
    /LLVM coverage sources changed after preparation/,
  )
})
