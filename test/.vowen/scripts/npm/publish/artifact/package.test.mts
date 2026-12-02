import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { gzipSync } from 'node:zlib'

import {
  NPM_ARTIFACT_DARWIN_BINARY_MAX_BYTES,
  NPM_ARTIFACT_PACKAGE_JSON_MAX_BYTES,
  inspectNpmArtifactPackage,
} from '../../../../../../.vowen/scripts/npm/publish/artifact/package.mts'
import type {
  NpmArtifactPackageAdapters,
  NpmArtifactPackageExpectation,
} from '../../../../../../.vowen/scripts/npm/publish/artifact/package.mts'
import type {
  PackInspection,
  PackListingEntry,
} from '../../../../../../.vowen/scripts/pack/inspect.mts'
import { PACK_APP_TRIPLETS as NATIVE_TARGETS } from '../../../../../../.vowen/scripts/util/pack-app-triplets.mts'

const EXPECTED: NpmArtifactPackageExpectation = {
  packageName: 'vowen',
  packageVersion: '1.2.3',
}

function sha256Hex(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

function nativeTargetPath(target: (typeof NATIVE_TARGETS)[number]): string {
  const executable = target.startsWith('win32-') ? '.exe' : ''
  return `package/dist/sea/socket-${target}${executable}`
}

function createUstarArchive(
  entries: ReadonlyArray<{ name: string; content: Buffer }>,
): Buffer {
  const blocks: Buffer[] = []
  for (const entry of entries) {
    const header = Buffer.alloc(512, 0)
    header.write(entry.name, 0, 100, 'utf8')
    header.write('0000644\0', 100, 8, 'ascii')
    header.write('0000000\0', 108, 8, 'ascii')
    header.write('0000000\0', 116, 8, 'ascii')
    header.write(
      `${entry.content.length.toString(8).padStart(11, '0')}\0`,
      124,
      12,
      'ascii',
    )
    header.write('00000000000\0', 136, 12, 'ascii')
    header.fill(0x20, 148, 156)
    header.write('0', 156, 1, 'ascii')
    header.write('ustar\0', 257, 6, 'ascii')
    header.write('00', 263, 2, 'ascii')
    let checksum = 0
    for (let i = 0; i < 512; i += 1) {
      checksum += header[i]!
    }
    header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
    blocks.push(header, entry.content)
    const remainder = entry.content.length % 512
    if (remainder !== 0) {
      blocks.push(Buffer.alloc(512 - remainder, 0))
    }
  }
  blocks.push(Buffer.alloc(1024, 0))
  return Buffer.concat(blocks)
}

function createFixture(options?: { includeDirectories?: boolean }) {
  const files = new Map<string, Buffer>()
  const listing: PackListingEntry[] = []
  const binaries: Record<string, string> = {}

  if (options?.includeDirectories) {
    listing.push(
      { mode: 'drwxr-xr-x', path: 'dist', rawPath: 'package/dist' },
      { mode: 'drwxr-xr-x', path: 'dist/sea', rawPath: 'package/dist/sea' },
    )
  }

  const pkgJson = {
    name: EXPECTED.packageName,
    version: EXPECTED.packageVersion,
  }
  const pkgJsonBytes = Buffer.from(JSON.stringify(pkgJson))
  files.set('package/package.json', pkgJsonBytes)
  listing.push({
    mode: '-rw-r--r--',
    path: 'package.json',
    rawPath: 'package/package.json',
  })

  for (const target of NATIVE_TARGETS) {
    const rawPath = nativeTargetPath(target)
    const content = Buffer.from(`binary-for-${target}`)
    files.set(rawPath, content)
    binaries[target] = sha256Hex(content)
    listing.push({
      mode: '-rwxr-xr-x',
      path: rawPath.slice('package/'.length),
      rawPath,
    })
  }

  const nativeManifestBytes = Buffer.from(
    JSON.stringify({
      binaries,
      mode: 'production',
      packageName: EXPECTED.packageName,
      packageVersion: EXPECTED.packageVersion,
    }),
  )
  files.set('package/dist/sea/manifest.generated.json', nativeManifestBytes)
  listing.push({
    mode: '-rw-r--r--',
    path: 'dist/sea/manifest.generated.json',
    rawPath: 'package/dist/sea/manifest.generated.json',
  })

  const inspection: PackInspection = {
    entries: listing.map(entry => entry.path),
    listing,
    packedManifest: pkgJson,
    packedScripts: undefined,
    tarball: '/tmp/fake-package.tgz',
  }

  const adapters: NpmArtifactPackageAdapters = {
    inspect: () => inspection,
    read: (_tarballPath, rawPath) => files.get(rawPath),
  }

  return { adapters, binaries, files, inspection, listing }
}

test('inspectNpmArtifactPackage inspects a real packed tarball with default adapters', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-artifact-pkg-'))
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
  })

  const { files } = createFixture()
  const entries = [...files.entries()].map(([name, content]) => ({
    content,
    name,
  }))
  const tarballPath = path.join(dir, 'package.tgz')
  writeFileSync(tarballPath, gzipSync(createUstarArchive(entries)))

  const inspected = inspectNpmArtifactPackage(tarballPath, EXPECTED)
  assert.deepEqual(
    inspected.darwinBinaries['darwin-arm64'],
    files.get('package/dist/sea/socket-darwin-arm64'),
  )
  assert.deepEqual(
    inspected.darwinBinaries['darwin-x64'],
    files.get('package/dist/sea/socket-darwin-x64'),
  )
})

test('inspectNpmArtifactPackage accepts explicit directory entries and validates darwin binaries', () => {
  const { adapters, files } = createFixture({ includeDirectories: true })
  const inspected = inspectNpmArtifactPackage(
    '/tmp/fake.tgz',
    EXPECTED,
    adapters,
  )
  assert.deepEqual(
    inspected.darwinBinaries['darwin-arm64'],
    files.get('package/dist/sea/socket-darwin-arm64'),
  )
  assert.deepEqual(
    inspected.darwinBinaries['darwin-x64'],
    files.get('package/dist/sea/socket-darwin-x64'),
  )
})

test('inspectNpmArtifactPackage rejects missing inspection and unsafe tarball paths', () => {
  assert.throws(
    () =>
      inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, {
        inspect: () => undefined,
      }),
    /Invalid npm artifact package\./,
  )

  {
    const { adapters, inspection } = createFixture()
    inspection.listing.push({
      mode: 'lrwxr-xr-x',
      path: 'dist/link',
      rawPath: 'package/dist/link',
    })
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }

  {
    const { adapters, inspection } = createFixture()
    inspection.listing.push({
      mode: '-rw-r--r--',
      path: 'dist/extra.txt',
      rawPath: 'package//dist/extra.txt',
    })
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }

  {
    const { adapters, inspection } = createFixture()
    inspection.listing.push({
      mode: '-rw-r--r--',
      path: 'outside.txt',
      rawPath: 'outside/outside.txt',
    })
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }

  {
    const { adapters, inspection } = createFixture()
    inspection.listing.push({
      mode: '-rw-r--r--',
      path: 'bad\u0001.txt',
      rawPath: 'package/bad\u0001.txt',
    })
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }

  {
    const { adapters, inspection } = createFixture()
    inspection.listing.push(
      { mode: 'drwxr-xr-x', path: 'dist', rawPath: 'package/dist' },
      { mode: 'drwxr-xr-x', path: 'dist/', rawPath: 'package/dist/' },
    )
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }

  {
    const { adapters, inspection } = createFixture()
    inspection.listing.push({
      mode: '-rw-r--r--',
      path: 'dist',
      rawPath: 'package/dist',
    })
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }
})

test('inspectNpmArtifactPackage rejects invalid package.json manifest cases', () => {
  {
    const { adapters, inspection } = createFixture()
    const index = inspection.listing.findIndex(
      entry => entry.rawPath === 'package/package.json',
    )
    inspection.listing.splice(index, 1)
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }

  {
    const { adapters, files } = createFixture()
    files.delete('package/package.json')
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }

  {
    const { adapters, files } = createFixture()
    files.set(
      'package/package.json',
      Buffer.alloc(NPM_ARTIFACT_PACKAGE_JSON_MAX_BYTES + 1, 0x20),
    )
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }

  {
    const { adapters, files } = createFixture()
    files.set('package/package.json', Buffer.from([0xff, 0xfe]))
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }

  {
    const { adapters, files } = createFixture()
    files.set('package/package.json', Buffer.from('[]'))
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }

  {
    const { adapters, files } = createFixture()
    files.set(
      'package/package.json',
      Buffer.from(JSON.stringify({ name: 'other', version: '1.2.3' })),
    )
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }

  {
    const { adapters, files } = createFixture()
    files.set(
      'package/package.json',
      Buffer.from(JSON.stringify({ name: 'vowen', version: '9.9.9' })),
    )
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }
})

test('inspectNpmArtifactPackage rejects invalid native manifest and target entries', () => {
  {
    const { adapters, inspection } = createFixture()
    const index = inspection.listing.findIndex(
      entry => entry.rawPath === 'package/dist/sea/manifest.generated.json',
    )
    inspection.listing.splice(index, 1)
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }

  {
    const { adapters, files } = createFixture()
    files.delete('package/dist/sea/manifest.generated.json')
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }

  {
    const { adapters, files } = createFixture()
    files.set(
      'package/dist/sea/manifest.generated.json',
      Buffer.alloc(NPM_ARTIFACT_PACKAGE_JSON_MAX_BYTES + 1, 0x20),
    )
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }

  {
    const { adapters, files } = createFixture()
    files.set('package/dist/sea/manifest.generated.json', Buffer.from('{'))
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }

  {
    const { adapters, files } = createFixture()
    files.set('package/dist/sea/manifest.generated.json', Buffer.from('[]'))
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }

  {
    const { adapters, binaries, files } = createFixture()
    files.set(
      'package/dist/sea/manifest.generated.json',
      Buffer.from(
        JSON.stringify({
          binaries,
          mode: 'development',
          packageName: EXPECTED.packageName,
          packageVersion: EXPECTED.packageVersion,
        }),
      ),
    )
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }

  {
    const { adapters, files } = createFixture()
    files.set(
      'package/dist/sea/manifest.generated.json',
      Buffer.from(
        JSON.stringify({
          binaries: null,
          mode: 'production',
          packageName: EXPECTED.packageName,
          packageVersion: EXPECTED.packageVersion,
        }),
      ),
    )
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }

  {
    const { adapters, binaries, files } = createFixture()
    const badBinaries = { ...binaries }
    delete badBinaries['win32-x64']
    badBinaries['unknown-target'] = binaries['win32-x64']!
    files.set(
      'package/dist/sea/manifest.generated.json',
      Buffer.from(
        JSON.stringify({
          binaries: badBinaries,
          mode: 'production',
          packageName: EXPECTED.packageName,
          packageVersion: EXPECTED.packageVersion,
        }),
      ),
    )
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }

  {
    const { adapters, binaries, files } = createFixture()
    files.set(
      'package/dist/sea/manifest.generated.json',
      Buffer.from(
        JSON.stringify({
          binaries: { ...binaries, 'linux-x64': 'not-a-sha256' },
          mode: 'production',
          packageName: EXPECTED.packageName,
          packageVersion: EXPECTED.packageVersion,
        }),
      ),
    )
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }

  {
    const { adapters, inspection } = createFixture()
    const index = inspection.listing.findIndex(
      entry => entry.rawPath === 'package/dist/sea/socket-win32-x64.exe',
    )
    inspection.listing.splice(index, 1)
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }
})

test('inspectNpmArtifactPackage rejects missing, oversized, or mismatched darwin binaries', () => {
  {
    const { adapters, files } = createFixture()
    files.delete('package/dist/sea/socket-darwin-arm64')
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }

  {
    const { adapters, files } = createFixture()
    files.set(
      'package/dist/sea/socket-darwin-x64',
      Buffer.allocUnsafe(NPM_ARTIFACT_DARWIN_BINARY_MAX_BYTES + 1),
    )
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }

  {
    const { adapters, files } = createFixture()
    files.set(
      'package/dist/sea/socket-darwin-arm64',
      Buffer.from('tampered-binary'),
    )
    assert.throws(
      () => inspectNpmArtifactPackage('/tmp/fake.tgz', EXPECTED, adapters),
      /Invalid npm artifact package\./,
    )
  }
})
