import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import process from 'node:process'
import { gzipSync } from 'node:zlib'

import type { PackListingEntry } from '../../../../../.vowen/scripts/pack/inspect.mts'
import type { ReservationRequest } from '../../../../../.vowen/scripts/release/reservation/provenance.mts'

const MOCK_KEY = Symbol.for('vowen.test.archivePackInspect')
const REAL_PACK_INSPECT_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/pack/inspect.mts'),
).href

interface ArchiveMockState {
  overrideListing: PackListingEntry[] | undefined
  overrideManifestBytes: Buffer | undefined | 'unset'
  overrideChangelogBytes: Buffer | undefined | 'unset'
}

const mockState: ArchiveMockState = {
  overrideListing: undefined,
  overrideManifestBytes: 'unset',
  overrideChangelogBytes: 'unset',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:archive-pack-inspect') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as real from ${JSON.stringify(REAL_PACK_INSPECT_URL)}
          const state = globalThis[Symbol.for('vowen.test.archivePackInspect')]
          export function inspectPackedTarball(tarball) {
            if (state.overrideListing !== undefined) {
              return {
                entries: state.overrideListing.map(item => item.path),
                listing: state.overrideListing,
                packedManifest: undefined,
                packedScripts: undefined,
                tarball,
              }
            }
            return real.inspectPackedTarball(tarball)
          }
          export function readPackEntryBytes(tarball, rawPath, options) {
            if (rawPath === 'package/package.json' && state.overrideManifestBytes !== 'unset') {
              return state.overrideManifestBytes
            }
            if (rawPath === 'package/CHANGELOG.md' && state.overrideChangelogBytes !== 'unset') {
              return state.overrideChangelogBytes
            }
            return real.readPackEntryBytes(tarball, rawPath, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/release/reservation/archive.mts',
      ) &&
      specifier === '../../pack/inspect.mts'
    ) {
      return { shortCircuit: true, url: 'mock:archive-pack-inspect' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  inspectReservationArchive,
  RESERVATION_ASSET_MAX_BYTES,
  RESERVATION_METADATA_MAX_BYTES,
} =
  await import('../../../../../.vowen/scripts/release/reservation/archive.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMocks(t: test.TestContext): void {
  mockState.overrideListing = undefined
  mockState.overrideManifestBytes = 'unset'
  mockState.overrideChangelogBytes = 'unset'
  t.after(() => {
    mockState.overrideListing = undefined
    mockState.overrideManifestBytes = 'unset'
    mockState.overrideChangelogBytes = 'unset'
  })
}

interface TarEntryInput {
  content?: Buffer | string | undefined
  linkname?: string | undefined
  mode?: number | undefined
  name: string
  typeflag?: string | undefined
}

function buildUstarTarball(entries: readonly TarEntryInput[]): Buffer {
  const blocks: Buffer[] = []
  for (const entry of entries) {
    const header = Buffer.alloc(512)
    const content =
      entry.content === undefined
        ? Buffer.alloc(0)
        : typeof entry.content === 'string'
          ? Buffer.from(entry.content, 'utf8')
          : entry.content
    const typeflag = entry.typeflag ?? '0'
    const mode = entry.mode ?? (typeflag === '5' ? 0o755 : 0o644)

    header.write(entry.name, 0, 100, 'utf8')
    header.write(`${mode.toString(8).padStart(7, '0')}\0`, 100, 8, 'ascii')
    header.write('0000000\0', 108, 8, 'ascii')
    header.write('0000000\0', 116, 8, 'ascii')
    header.write(
      `${content.length.toString(8).padStart(11, '0')}\0`,
      124,
      12,
      'ascii',
    )
    header.write('00000000000\0', 136, 12, 'ascii')
    header.fill(' ', 148, 156, 'ascii')
    header.write(typeflag, 156, 1, 'ascii')
    if (entry.linkname) {
      header.write(entry.linkname, 157, 100, 'utf8')
    }
    header.write('ustar\0', 257, 6, 'ascii')
    header.write('00', 263, 2, 'ascii')

    let checksum = 0
    for (let index = 0; index < 512; index += 1) {
      checksum += header[index]!
    }
    header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')

    blocks.push(header)
    if (content.length > 0) {
      blocks.push(content)
      const remainder = content.length % 512
      if (remainder !== 0) {
        blocks.push(Buffer.alloc(512 - remainder))
      }
    }
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}

const VALID_REQUEST: ReservationRequest = {
  name: '@vowen/example',
  version: '1.2.3',
  source: {
    attested: true,
    repository: 'VowenDev/vowen',
    sha: 'a'.repeat(40),
    workflow: '.github/workflows/publish-npm.yml',
  },
  tag: {
    commit: 'b'.repeat(40),
    tag: 'v1.2.3',
  },
}

const VALID_MANIFEST = JSON.stringify({
  name: VALID_REQUEST.name,
  version: VALID_REQUEST.version,
})
const VALID_CHANGELOG = Buffer.from('# Changelog\n\n## 1.2.3\n', 'utf8')

test('inspectReservationArchive accepts a valid package tarball with subdirectories', t => {
  resetMocks(t)
  const tgz = buildUstarTarball([
    { name: 'package/package.json', content: VALID_MANIFEST },
    { name: 'package/CHANGELOG.md', content: VALID_CHANGELOG },
    { name: 'package/dist', typeflag: '5' },
    { name: 'package/dist/index.js', content: 'export const x = 1\n' },
  ])
  inspectReservationArchive(tgz, VALID_REQUEST, VALID_CHANGELOG)
})

test('inspectReservationArchive rejects oversized and unparseable tarballs', t => {
  resetMocks(t)
  const oversized = new Uint8Array(RESERVATION_ASSET_MAX_BYTES + 1)
  assert.throws(
    () => inspectReservationArchive(oversized, VALID_REQUEST, VALID_CHANGELOG),
    /Saw an oversized package archive;/u,
  )

  assert.throws(
    () =>
      inspectReservationArchive(
        Buffer.from('not a gzip tarball', 'utf8'),
        VALID_REQUEST,
        VALID_CHANGELOG,
      ),
    /Saw an invalid package archive;/u,
  )
})

test('inspectReservationArchive rejects structural hazards, unsafe paths, and file-as-directory conflicts', t => {
  resetMocks(t)

  // Symlink triggers classifyPackStructure
  const withSymlink = buildUstarTarball([
    { name: 'package/package.json', content: VALID_MANIFEST },
    { name: 'package/CHANGELOG.md', content: VALID_CHANGELOG },
    {
      name: 'package/link',
      typeflag: '2',
      linkname: '../outside',
      mode: 0o777,
    },
  ])
  assert.throws(
    () =>
      inspectReservationArchive(withSymlink, VALID_REQUEST, VALID_CHANGELOG),
    /Saw an invalid package archive;/u,
  )

  // Non-normalized path (double slash) triggers entryPath !== entry.rawPath
  const withDoubleSlash = buildUstarTarball([
    { name: 'package/package.json', content: VALID_MANIFEST },
    { name: 'package/CHANGELOG.md', content: VALID_CHANGELOG },
    { name: 'package//index.js', content: 'export {}\n' },
  ])
  assert.throws(
    () =>
      inspectReservationArchive(
        withDoubleSlash,
        VALID_REQUEST,
        VALID_CHANGELOG,
      ),
    /Saw an unsafe or conflicting archive path;/u,
  )

  // Entry outside package/
  const outsidePackage = buildUstarTarball([
    { name: 'package/package.json', content: VALID_MANIFEST },
    { name: 'package/CHANGELOG.md', content: VALID_CHANGELOG },
    { name: 'extra/file.txt', content: 'oops' },
  ])
  assert.throws(
    () =>
      inspectReservationArchive(outsidePackage, VALID_REQUEST, VALID_CHANGELOG),
    /Saw an unsafe or conflicting archive path;/u,
  )

  // Regular file used as a parent directory
  const fileAsParent = buildUstarTarball([
    { name: 'package/package.json', content: VALID_MANIFEST },
    { name: 'package/CHANGELOG.md', content: VALID_CHANGELOG },
    { name: 'package/sub', content: 'file' },
    { name: 'package/sub/nested.js', content: 'export {}\n' },
  ])
  assert.throws(
    () =>
      inspectReservationArchive(fileAsParent, VALID_REQUEST, VALID_CHANGELOG),
    /Saw an archive file used as a directory;/u,
  )
})

test('inspectReservationArchive rejects missing, oversized, non-regular, or mismatched metadata', t => {
  resetMocks(t)

  // Missing CHANGELOG.md
  const missingChangelog = buildUstarTarball([
    { name: 'package/package.json', content: VALID_MANIFEST },
  ])
  assert.throws(
    () =>
      inspectReservationArchive(
        missingChangelog,
        VALID_REQUEST,
        VALID_CHANGELOG,
      ),
    /Saw missing regular archive metadata;/u,
  )

  // CHANGELOG.md is a directory instead of a regular file
  const dirChangelog = buildUstarTarball([
    { name: 'package/package.json', content: VALID_MANIFEST },
    { name: 'package/CHANGELOG.md', typeflag: '5' },
  ])
  assert.throws(
    () =>
      inspectReservationArchive(dirChangelog, VALID_REQUEST, VALID_CHANGELOG),
    /Saw missing regular archive metadata;/u,
  )

  // Unmatched CHANGELOG.md bytes
  const wrongChangelog = buildUstarTarball([
    { name: 'package/package.json', content: VALID_MANIFEST },
    { name: 'package/CHANGELOG.md', content: 'different changelog' },
  ])
  assert.throws(
    () =>
      inspectReservationArchive(wrongChangelog, VALID_REQUEST, VALID_CHANGELOG),
    /Saw unmatched packed reservation metadata;/u,
  )

  // Oversized CHANGELOG.md causes readPackEntryBytes to return undefined
  const oversizedChangelog = buildUstarTarball([
    { name: 'package/package.json', content: VALID_MANIFEST },
    {
      name: 'package/CHANGELOG.md',
      content: Buffer.alloc(RESERVATION_METADATA_MAX_BYTES + 1024, 0x61),
    },
  ])
  assert.throws(
    () =>
      inspectReservationArchive(
        oversizedChangelog,
        VALID_REQUEST,
        VALID_CHANGELOG,
      ),
    /Saw unmatched packed reservation metadata;/u,
  )

  // Mismatched name or version in packed package.json
  const wrongName = buildUstarTarball([
    {
      name: 'package/package.json',
      content: JSON.stringify({ name: 'other-pkg', version: '1.2.3' }),
    },
    { name: 'package/CHANGELOG.md', content: VALID_CHANGELOG },
  ])
  assert.throws(
    () => inspectReservationArchive(wrongName, VALID_REQUEST, VALID_CHANGELOG),
    /Saw unmatched packed package identity or version;/u,
  )

  const wrongVersion = buildUstarTarball([
    {
      name: 'package/package.json',
      content: JSON.stringify({ name: VALID_REQUEST.name, version: '9.9.9' }),
    },
    { name: 'package/CHANGELOG.md', content: VALID_CHANGELOG },
  ])
  assert.throws(
    () =>
      inspectReservationArchive(wrongVersion, VALID_REQUEST, VALID_CHANGELOG),
    /Saw unmatched packed package identity or version;/u,
  )
})

test('inspectReservationArchive rejects control-character paths and unreadable manifest via mocked pack inspector', t => {
  resetMocks(t)

  mockState.overrideListing = [
    {
      mode: '-rw-r--r--',
      path: 'package.json',
      rawPath: 'package/package.json',
    },
    {
      mode: '-rw-r--r--',
      path: 'CHANGELOG.md',
      rawPath: 'package/CHANGELOG.md',
    },
    { mode: '-rw-r--r--', path: 'bad\x07file', rawPath: 'package/bad\x07file' },
  ]
  assert.throws(
    () =>
      inspectReservationArchive(
        Buffer.from('stub'),
        VALID_REQUEST,
        VALID_CHANGELOG,
      ),
    /Saw an unsafe or conflicting archive path;/u,
  )

  mockState.overrideListing = [
    {
      mode: '-rw-r--r--',
      path: 'package.json',
      rawPath: 'package/package.json',
    },
    {
      mode: '-rw-r--r--',
      path: 'CHANGELOG.md',
      rawPath: 'package/CHANGELOG.md',
    },
  ]
  mockState.overrideManifestBytes = undefined
  mockState.overrideChangelogBytes = VALID_CHANGELOG
  assert.throws(
    () =>
      inspectReservationArchive(
        Buffer.from('stub'),
        VALID_REQUEST,
        VALID_CHANGELOG,
      ),
    /Saw unmatched packed reservation metadata;/u,
  )
})
