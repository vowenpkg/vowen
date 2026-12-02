import assert from 'node:assert/strict'
import {
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { gzipSync, zstdCompressSync } from 'node:zlib'

import { mapArchiveRecords } from '../../../../../.vowen/scripts/cache/archive/paths.mts'
import type { MappedRecord } from '../../../../../.vowen/scripts/cache/archive/paths.mts'
import { scanCacheTar } from '../../../../../.vowen/scripts/cache/archive/read-tar.mts'

const RESTORE_MODULE_URL = new URL(
  '../../../../../.vowen/scripts/cache/archive/restore.mts',
  import.meta.url,
).href
const FS_MOCK_URL = new URL(
  './vowen-cache-restore-fs-mock.mjs',
  import.meta.url,
).href
const FS_MOCK_KEY = Symbol.for('vowen.cache.archive.restore.test.fsMock')

interface FsMockState {
  lstatSync?: ((pathname: string) => ReturnType<typeof lstatSync>) | undefined
  renameSync?: ((oldPath: string, newPath: string) => void) | undefined
}

const fsMockState: FsMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[FS_MOCK_KEY] = fsMockState

registerHooks({
  load(url, context, nextLoad) {
    if (url === FS_MOCK_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
import * as realFs from 'node:fs'
const state = globalThis[Symbol.for('vowen.cache.archive.restore.test.fsMock')]
export const chmodSync = realFs.chmodSync
export const copyFileSync = realFs.copyFileSync
export const linkSync = realFs.linkSync
export const mkdirSync = realFs.mkdirSync
export const mkdtempSync = realFs.mkdtempSync
export const readdirSync = realFs.readdirSync
export const readlinkSync = realFs.readlinkSync
export const realpathSync = realFs.realpathSync
export const rmSync = realFs.rmSync
export const symlinkSync = realFs.symlinkSync
export function lstatSync(pathname) {
  return state.lstatSync ? state.lstatSync(pathname) : realFs.lstatSync(pathname)
}
export function renameSync(oldPath, newPath) {
  return state.renameSync
    ? state.renameSync(oldPath, newPath)
    : realFs.renameSync(oldPath, newPath)
}
`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RESTORE_MODULE_URL && specifier === 'node:fs') {
      return { shortCircuit: true, url: FS_MOCK_URL }
    }
    return nextResolve(specifier, context)
  },
})

const {
  archiveDirectoryPaths,
  assertDestinationType,
  canonicalRoot,
  chmodStaged,
  createStagedLinks,
  ensureStageParent,
  exists,
  preflightDestinations,
  publishDirectory,
  publishEntry,
  publishFile,
  publishRoots,
  publishSymlink,
  requireLink,
  restoreValidatedCacheArchive,
  stageRecord,
  stagedPath,
  symlinkKindsFor,
} = await import('../../../../../.vowen/scripts/cache/archive/restore.mts')

interface Entry {
  content?: string
  link?: string
  name: string
  type?: string
}

function octal(
  header: Buffer,
  start: number,
  length: number,
  value: number,
): void {
  header.write(
    `${value.toString(8).padStart(length - 1, '0')}\0`,
    start,
    length,
    'ascii',
  )
}

function tarEntry({
  name,
  content = '',
  type = '0',
  link = '',
}: Entry): Buffer {
  const bytes = Buffer.from(content)
  const header = Buffer.alloc(512)
  header.write(name, 0, 100, 'utf8')
  octal(header, 100, 8, type === '5' ? 0o755 : 0o644)
  octal(header, 108, 8, 0)
  octal(header, 116, 8, 0)
  octal(header, 124, 12, bytes.length)
  octal(header, 136, 12, 1)
  header.fill(0x20, 148, 156)
  header[156] = type.charCodeAt(0)
  header.write(link, 157, 100, 'utf8')
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  let checksum = 0
  for (const byte of header) {
    checksum += byte
  }
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
  const padded = Buffer.alloc(Math.ceil(bytes.length / 512) * 512)
  bytes.copy(padded)
  return Buffer.concat([header, padded])
}

function paxRecord(key: string, value: string): Buffer {
  const base = `${key}=${value}\n`
  let length = base.length + 2
  for (;;) {
    const record = `${length} ${base}`
    if (record.length === length) {
      return Buffer.from(record)
    }
    length = record.length
  }
}

function archive(
  entries: readonly Entry[],
  pax?: { key: string; value: string },
): Buffer {
  const body = entries.map(entry => tarEntry(entry))
  if (pax) {
    body.unshift(
      tarEntry({
        name: 'PaxHeader',
        type: 'x',
        content: paxRecord(pax.key, pax.value).toString(),
      }),
    )
  }
  body.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(body))
}

function fixture(t: { after(callback: () => void): void }) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-cache-archive-'))
  const workspace = path.join(base, 'work', 'project', 'repo')
  const store = path.join(base, 'home', '.cache', 'pnpm', 'store')
  const archivePath = path.join(base, 'cache.tgz')
  mkdirSync(workspace, { recursive: true })
  mkdirSync(store, { recursive: true })
  t.after(() => rmSync(base, { recursive: true, force: true }))
  return { archivePath, base, store, workspace }
}

function storeMember(
  workspace: string,
  store: string,
  relative: string,
): string {
  return path
    .relative(workspace, path.join(store, relative))
    .replace(/\\/g, '/')
}

test('streams PAX archives and restores legitimate requested pnpm store paths outside the workspace', async t => {
  const { archivePath, base, store, workspace } = fixture(t)
  writeFileSync(
    archivePath,
    archive([{ name: 'short', content: 'value' }], {
      key: 'path',
      value: storeMember(workspace, store, 'files/entry.txt'),
    }),
  )
  const records = await scanCacheTar(
    archivePath,
    'gzip',
    path.join(base, 'blobs'),
  )
  assert.equal(
    records[0]?.name,
    storeMember(workspace, store, 'files/entry.txt'),
  )
  assert.deepEqual(
    mapArchiveRecords(records, workspace, [store]).map(item => item.relative),
    ['files/entry.txt'],
  )
  await restoreValidatedCacheArchive(archivePath, 'gzip', [store], workspace, {
    tempDirectory: base,
  })
  assert.equal(
    readFileSync(path.join(store, 'files/entry.txt'), 'utf8'),
    'value',
  )
})

test('ignores empty zero-byte tar root records and still restores cache entries', async t => {
  const { archivePath, base, store, workspace } = fixture(t)
  writeFileSync(
    archivePath,
    archive([
      { name: '', content: '' },
      { name: './', type: '5' },
      {
        name: storeMember(workspace, store, 'files/entry.txt'),
        content: 'value',
      },
    ]),
  )
  const records = await scanCacheTar(
    archivePath,
    'gzip',
    path.join(base, 'blobs'),
  )
  assert.equal(records.length, 1)
  await restoreValidatedCacheArchive(archivePath, 'gzip', [store], workspace, {
    tempDirectory: base,
  })
  assert.equal(
    readFileSync(path.join(store, 'files/entry.txt'), 'utf8'),
    'value',
  )
})

test('falls back to the validated tar header path when a PAX path is empty', async t => {
  const { archivePath, base } = fixture(t)
  writeFileSync(
    archivePath,
    archive([{ name: 'safe.txt', content: 'value' }], {
      key: 'path',
      value: '',
    }),
  )
  const records = await scanCacheTar(
    archivePath,
    'gzip',
    path.join(base, 'blobs'),
  )
  assert.equal(records[0]?.name, 'safe.txt')
})

test('rejects a sibling path before publishing any staged member', async t => {
  const { archivePath, base, store, workspace } = fixture(t)
  mkdirSync(path.join(store, 'files'), { recursive: true })
  writeFileSync(path.join(store, 'files', 'keep.txt'), 'old')
  writeFileSync(
    archivePath,
    archive([
      { name: storeMember(workspace, store, 'files/new.txt'), content: 'new' },
      {
        name: storeMember(workspace, store, '../secrets/token'),
        content: 'secret',
      },
    ]),
  )
  await assert.rejects(
    restoreValidatedCacheArchive(archivePath, 'gzip', [store], workspace, {
      tempDirectory: base,
    }),
    /outside the requested paths/,
  )
  assert.equal(
    readFileSync(path.join(store, 'files', 'keep.txt'), 'utf8'),
    'old',
  )
  assert.deepEqual(readdirSync(path.join(store, 'files')), ['keep.txt'])
})

test('rejects absolute paths and symlinks that leave the requested cache root', async t => {
  const { archivePath, base, store, workspace } = fixture(t)
  for (const bad of [
    archive([{ name: '/etc/passwd', content: 'bad' }]),
    archive([
      {
        name: storeMember(workspace, store, 'link'),
        type: '2',
        link: '../../../../etc/passwd',
      },
    ]),
    archive([
      {
        name: storeMember(workspace, store, 'link'),
        type: '1',
        link: storeMember(workspace, store, '../outside'),
      },
    ]),
  ]) {
    writeFileSync(archivePath, bad)
    await assert.rejects(
      restoreValidatedCacheArchive(archivePath, 'gzip', [store], workspace, {
        tempDirectory: base,
      }),
    )
    assert.deepEqual(readdirSync(store), [])
  }
})

test('restores contained symlinks and hardlinks while preserving unrelated files', async t => {
  const { archivePath, base, store, workspace } = fixture(t)
  writeFileSync(path.join(store, 'keep.txt'), 'keep')
  writeFileSync(
    archivePath,
    archive([
      {
        name: storeMember(workspace, store, 'nested/target.txt'),
        content: 'cache',
      },
      {
        name: storeMember(workspace, store, 'nested/hard.txt'),
        type: '1',
        link: storeMember(workspace, store, 'nested/target.txt'),
      },
      {
        name: storeMember(workspace, store, 'nested/link.txt'),
        type: '2',
        link: 'target.txt',
      },
    ]),
  )
  await restoreValidatedCacheArchive(archivePath, 'gzip', [store], workspace, {
    tempDirectory: base,
  })
  assert.equal(
    readFileSync(path.join(store, 'nested', 'target.txt'), 'utf8'),
    'cache',
  )
  assert.equal(
    readFileSync(path.join(store, 'nested', 'hard.txt'), 'utf8'),
    'cache',
  )
  assert.equal(
    readFileSync(path.join(store, 'nested', 'link.txt'), 'utf8'),
    'cache',
  )
  assert.equal(readFileSync(path.join(store, 'keep.txt'), 'utf8'), 'keep')
})

test('allows a relative symlink target at the workspace root', t => {
  const { store, workspace } = fixture(t)
  const link = path.join(store, 'files', 'workspace-root')
  const [record] = mapArchiveRecords(
    [
      {
        name: storeMember(workspace, store, 'files/workspace-root'),
        type: 'symlink',
        linkPath: path.relative(path.dirname(link), workspace),
        mode: 0o777,
        size: 0,
      },
    ],
    workspace,
    [store],
  )
  assert.equal(record?.linkDestination, workspace)
})

test('rejects duplicate members, special files, bad checksums, and truncated payloads', async t => {
  const { archivePath, base, store, workspace } = fixture(t)
  const member = storeMember(workspace, store, 'value')
  const badChecksum = archive([{ name: member, content: 'one' }])
  badChecksum[10] = badChecksum[10]! ^ 1
  const truncated = gzipSync(
    Buffer.concat([
      tarEntry({ name: member, content: 'long payload' }).subarray(0, 512 + 3),
      Buffer.alloc(1024),
    ]),
  )
  for (const bytes of [
    archive([
      { name: member, content: 'one' },
      { name: member, content: 'two' },
    ]),
    archive([{ name: member, type: '3' }]),
    badChecksum,
    truncated,
  ]) {
    writeFileSync(archivePath, bytes)
    await assert.rejects(
      restoreValidatedCacheArchive(archivePath, 'gzip', [store], workspace, {
        tempDirectory: base,
      }),
    )
    assert.deepEqual(readdirSync(store), [])
  }
})

test('rejects malformed and truncated PAX metadata before publishing entries', async t => {
  const { archivePath, base, store, workspace } = fixture(t)
  const member = storeMember(workspace, store, 'value')
  const entry = tarEntry({ name: member, content: 'must not publish' })
  const malformed = tarEntry({
    name: 'PaxHeader',
    type: 'x',
    content: '8 path=x\n',
  })
  const truncated = tarEntry({
    name: 'PaxHeader',
    type: 'x',
    content: '30 path=unterminated',
  })
  for (const bytes of [
    gzipSync(Buffer.concat([malformed, entry, Buffer.alloc(1024)])),
    gzipSync(
      Buffer.concat([truncated.subarray(0, 512 + 8), Buffer.alloc(1024)]),
    ),
  ]) {
    writeFileSync(archivePath, bytes)
    await assert.rejects(
      restoreValidatedCacheArchive(archivePath, 'gzip', [store], workspace, {
        tempDirectory: base,
      }),
    )
    assert.deepEqual(readdirSync(store), [])
  }
})

test('applies GNU long names before checking the requested cache root', async t => {
  const { archivePath, base, store, workspace } = fixture(t)
  const member = storeMember(workspace, store, 'long/'.repeat(12) + 'entry.txt')
  writeFileSync(
    archivePath,
    gzipSync(
      Buffer.concat([
        tarEntry({ name: 'LongLink', type: 'L', content: `${member}\0` }),
        tarEntry({ name: 'short', content: 'long name' }),
        Buffer.alloc(1024),
      ]),
    ),
  )
  await restoreValidatedCacheArchive(archivePath, 'gzip', [store], workspace, {
    tempDirectory: base,
  })
  assert.equal(
    readFileSync(path.join(store, 'long/'.repeat(12), 'entry.txt'), 'utf8'),
    'long name',
  )
})

test('restores the same tar format when compressed with zstd', async t => {
  const { archivePath, base, store, workspace } = fixture(t)
  const member = storeMember(workspace, store, 'zstd/value')
  writeFileSync(
    archivePath,
    zstdCompressSync(
      Buffer.concat([
        tarEntry({ name: member, content: 'zstd cache' }),
        Buffer.alloc(1024),
      ]),
    ),
  )
  await restoreValidatedCacheArchive(
    archivePath,
    'zstd-without-long',
    [store],
    workspace,
    {
      tempDirectory: base,
    },
  )
  assert.equal(
    readFileSync(path.join(store, 'zstd', 'value'), 'utf8'),
    'zstd cache',
  )
})

test('refuses to publish through a preexisting symlink under the cache root', async t => {
  const { archivePath, base, store, workspace } = fixture(t)
  const outside = path.join(base, 'outside')
  mkdirSync(outside)
  symlinkSync(outside, path.join(store, 'nested'))
  writeFileSync(
    archivePath,
    archive([
      { name: storeMember(workspace, store, 'nested/file.txt'), content: 'no' },
    ]),
  )
  await assert.rejects(
    restoreValidatedCacheArchive(archivePath, 'gzip', [store], workspace, {
      tempDirectory: base,
    }),
    /symlink/,
  )
  assert.deepEqual(readdirSync(outside), [])
})

function makeRecord(overrides: Partial<MappedRecord>): MappedRecord {
  return {
    destination: '/tmp/dest',
    mode: 0o644,
    name: 'file.txt',
    relative: 'file.txt',
    root: '/tmp',
    rootIndex: 0,
    size: 0,
    type: 'file',
    ...overrides,
  }
}

test('exists rethrows non-ENOENT errors', t => {
  const { base } = fixture(t)
  const filePath = path.join(base, 'regular-file')
  writeFileSync(filePath, 'x')
  assert.throws(
    () => exists(path.join(filePath, 'child')),
    (error: NodeJS.ErrnoException) => error.code === 'ENOTDIR',
  )
})

test('canonicalRoot resolves missing ancestors, rejects symlinks, and rejects unrooted paths', t => {
  const { base, store } = fixture(t)
  const missing = path.join(store, 'missing', 'nested')
  assert.equal(
    canonicalRoot(missing),
    path.join(realpathSync(store), 'missing', 'nested'),
  )

  const symlinkRoot = path.join(base, 'symlink-root')
  symlinkSync(store, symlinkRoot)
  assert.throws(
    () => canonicalRoot(symlinkRoot),
    /Refusing to restore into a symlink cache path/,
  )

  t.after(() => {
    fsMockState.lstatSync = undefined
  })
  fsMockState.lstatSync = () => {
    const error = new Error('ENOENT') as NodeJS.ErrnoException
    error.code = 'ENOENT'
    throw error
  }
  assert.throws(
    () => canonicalRoot('/missing-root'),
    /Cache path has no existing parent/,
  )
})

test('stagedPath and ensureStageParent handle root-level paths and escaped stage roots', t => {
  const { base } = fixture(t)
  const stage = path.join(base, 'stage')
  mkdirSync(stage, { recursive: true })

  assert.equal(
    stagedPath(stage, makeRecord({ relative: '', rootIndex: 2 })),
    path.join(stage, 'roots', '2', 'contents'),
  )
  assert.throws(
    () => ensureStageParent(stage, stage),
    /Internal cache staging path escaped its root/,
  )
  assert.throws(
    () => ensureStageParent(stage, path.join(stage, '..', 'outside', 'file')),
    /Internal cache staging path escaped its root/,
  )
})

test('chmodStaged skips links, rethrows errors on POSIX, and ignores errors on win32', t => {
  const { base } = fixture(t)
  assert.doesNotThrow(() =>
    chmodStaged(
      makeRecord({ type: 'symlink' }),
      path.join(base, 'nonexistent'),
    ),
  )
  assert.doesNotThrow(() =>
    chmodStaged(
      makeRecord({ type: 'hardlink' }),
      path.join(base, 'nonexistent'),
    ),
  )
  assert.throws(
    () =>
      chmodStaged(makeRecord({ type: 'file' }), path.join(base, 'nonexistent')),
    (error: NodeJS.ErrnoException) => error.code === 'ENOENT',
  )

  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  t.after(() => {
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform)
    }
  })
  Object.defineProperty(process, 'platform', {
    configurable: true,
    value: 'win32',
  })
  assert.doesNotThrow(() =>
    chmodStaged(makeRecord({ type: 'file' }), path.join(base, 'nonexistent')),
  )
})

test('createStagedLinks rejects missing hardlinks and detects directory symlinks', t => {
  const { base } = fixture(t)
  const stage = path.join(base, 'stage')
  mkdirSync(stage, { recursive: true })

  assert.throws(
    () =>
      createStagedLinks(stage, [
        makeRecord({
          destination: path.join(base, 'hard'),
          linkDestination: path.join(base, 'missing'),
          linkPath: 'missing',
          relative: 'hard',
          type: 'hardlink',
        }),
      ]),
    /Cache hardlink target is missing/,
  )

  const dirRecord = makeRecord({
    destination: path.join(base, 'dir'),
    mode: 0o755,
    relative: 'dir',
    type: 'directory',
  })
  const linkRecord = makeRecord({
    destination: path.join(base, 'dir-link'),
    linkDestination: dirRecord.destination,
    linkPath: 'dir',
    relative: 'dir-link',
    type: 'symlink',
  })
  mkdirSync(stagedPath(stage, dirRecord), { recursive: true })
  createStagedLinks(stage, [dirRecord, linkRecord])
  assert.equal(readlinkSync(stagedPath(stage, linkRecord)), 'dir')
})

test('preflightDestinations and assertDestinationType reject parent files and type conflicts', t => {
  const { base, store } = fixture(t)
  const realStore = realpathSync(store)
  const parentFile = path.join(realStore, 'not-a-dir')
  writeFileSync(parentFile, 'x')
  const childUnderFile = path.join(parentFile, 'child.txt')
  t.after(() => {
    fsMockState.lstatSync = undefined
  })
  fsMockState.lstatSync = pathname => {
    if (pathname === childUnderFile) {
      const error = new Error('ENOENT') as NodeJS.ErrnoException
      error.code = 'ENOENT'
      throw error
    }
    return lstatSync(pathname)
  }
  assert.throws(
    () =>
      preflightDestinations([
        makeRecord({
          destination: childUnderFile,
          relative: 'not-a-dir/child.txt',
          root: realStore,
        }),
      ]),
    /Cache destination parent is not a directory/,
  )
  fsMockState.lstatSync = undefined

  const existingFile = path.join(realStore, 'existing-file')
  writeFileSync(existingFile, 'old')
  assert.throws(
    () =>
      preflightDestinations([
        makeRecord({
          destination: existingFile,
          relative: 'existing-file',
          root: realStore,
          type: 'directory',
        }),
      ]),
    /Cache destination type conflicts with archived directory/,
  )
  assert.throws(
    () =>
      assertDestinationType(
        makeRecord({
          destination: existingFile,
          linkDestination: path.join(realStore, 'target'),
          linkPath: 'target',
          type: 'symlink',
        }),
        lstatSync(existingFile),
      ),
    /Refusing to replace an existing cache path with an archive symlink/,
  )

  const existingDir = path.join(realStore, 'existing-dir')
  mkdirSync(existingDir)
  assert.throws(
    () =>
      preflightDestinations([
        makeRecord({
          destination: existingDir,
          relative: 'existing-dir',
          root: realStore,
          type: 'file',
        }),
      ]),
    /Cache destination type conflicts with archived file/,
  )

  assert.doesNotThrow(() =>
    preflightDestinations([
      makeRecord({
        destination: existingFile,
        relative: 'existing-file',
        root: realStore,
        type: 'file',
      }),
    ]),
  )
  assert.equal(base.length > 0, true)
})

test('archiveDirectoryPaths, symlinkKindsFor, and stageRecord handle directories and missing blobs', t => {
  const { base, store } = fixture(t)
  const onDiskDir = path.join(store, 'on-disk-dir')
  mkdirSync(onDiskDir)

  const dirRec = makeRecord({
    destination: path.join(store, 'archived-dir'),
    relative: 'archived-dir',
    root: store,
    type: 'directory',
  })
  const linkToArchivedDir = makeRecord({
    destination: path.join(store, 'link-archived'),
    linkDestination: dirRec.destination,
    linkPath: 'archived-dir',
    relative: 'link-archived',
    root: store,
    type: 'symlink',
  })
  const linkToDiskDir = makeRecord({
    destination: path.join(store, 'link-disk'),
    linkDestination: onDiskDir,
    linkPath: 'on-disk-dir',
    relative: 'link-disk',
    root: store,
    type: 'symlink',
  })
  const linkToMissing = makeRecord({
    destination: path.join(store, 'link-missing'),
    linkDestination: path.join(store, 'not-there'),
    linkPath: 'not-there',
    relative: 'link-missing',
    root: store,
    type: 'symlink',
  })

  const dirs = archiveDirectoryPaths([dirRec])
  assert.equal(dirs.has(dirRec.destination), true)
  const kinds = symlinkKindsFor([
    dirRec,
    linkToArchivedDir,
    linkToDiskDir,
    linkToMissing,
  ])
  assert.equal(kinds.get(linkToArchivedDir.destination), 'dir')
  assert.equal(kinds.get(linkToDiskDir.destination), 'dir')
  assert.equal(kinds.get(linkToMissing.destination), 'file')

  const stage = path.join(base, 'stage')
  mkdirSync(stage, { recursive: true })
  assert.throws(
    () => stageRecord(stage, makeRecord({ blob: undefined, type: 'file' })),
    /Cache archive file has no staged bytes/,
  )
})

test('publish helpers handle missing roots, type conflicts, EXDEV fallback, symlinks, and unsupported entries', t => {
  const { base, store } = fixture(t)
  const stageRoots = path.join(base, 'stage-roots')
  mkdirSync(stageRoots, { recursive: true })

  // Missing staged root contents directory is safely skipped.
  assert.doesNotThrow(() =>
    publishRoots(
      stageRoots,
      [makeRecord({ root: store, rootIndex: 0 })],
      [store],
      new Map(),
    ),
  )

  const srcDir = path.join(base, 'src-dir')
  mkdirSync(srcDir)
  const destFile = path.join(store, 'dest-file')
  writeFileSync(destFile, 'old')
  assert.throws(
    () => publishDirectory(srcDir, destFile, new Map()),
    /Cache destination type conflicts with archived directory/,
  )

  const srcLink = path.join(base, 'src-link')
  symlinkSync('target', srcLink)
  assert.equal(requireLink(srcLink), 'target')
  assert.throws(
    () => publishSymlink(srcLink, destFile, 'file'),
    /Refusing to replace an existing cache path with an archive symlink/,
  )

  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  t.after(() => {
    fsMockState.lstatSync = undefined
    fsMockState.renameSync = undefined
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform)
    }
  })
  Object.defineProperty(process, 'platform', {
    configurable: true,
    value: 'win32',
  })
  const winLinkDest = path.join(store, 'win-link')
  publishSymlink(srcLink, winLinkDest, 'dir')
  assert.equal(readlinkSync(winLinkDest), 'target')
  if (originalPlatform) {
    Object.defineProperty(process, 'platform', originalPlatform)
  }

  const destDir = path.join(store, 'dest-dir')
  mkdirSync(destDir)
  const srcFile = path.join(base, 'src-file')
  writeFileSync(srcFile, 'new-content')
  assert.throws(
    () => publishFile(srcFile, destDir),
    /Cache destination type conflicts with archived file/,
  )
  assert.throws(
    () => publishFile(path.join(base, 'missing-src'), destFile),
    (error: NodeJS.ErrnoException) => error.code === 'ENOENT',
  )

  // Overwrite existing file via EXDEV fallback.
  fsMockState.renameSync = () => {
    const error = new Error('EXDEV') as NodeJS.ErrnoException
    error.code = 'EXDEV'
    throw error
  }
  publishFile(srcFile, destFile)
  fsMockState.renameSync = undefined
  assert.equal(readFileSync(destFile, 'utf8'), 'new-content')
  assert.equal(exists(srcFile), false)

  // Refuse replacing symlink destination and unsupported staged source entry.
  const destSymlink = path.join(store, 'dest-symlink')
  symlinkSync('target', destSymlink)
  const srcFile2 = path.join(base, 'src-file-2')
  writeFileSync(srcFile2, 'x')
  assert.throws(
    () => publishEntry(srcFile2, destSymlink, new Map()),
    /Refusing to replace a symlink cache destination/,
  )

  const specialSrc = path.join(base, 'special-entry')
  fsMockState.lstatSync = pathname => {
    if (pathname === specialSrc) {
      return {
        isDirectory: () => false,
        isFile: () => false,
        isSymbolicLink: () => false,
      } as ReturnType<typeof lstatSync>
    }
    return lstatSync(pathname)
  }
  assert.throws(
    () => publishEntry(specialSrc, path.join(store, 'unused'), new Map()),
    /Unsupported staged cache entry/,
  )
})

test('restoreValidatedCacheArchive restores directories, overwrites files, and uses default tempDirectory', async t => {
  const { archivePath, base, store, workspace } = fixture(t)
  const freshRoot = path.join(base, 'fresh-root')
  const singleFileRoot = path.join(base, 'single-file')
  writeFileSync(singleFileRoot, 'old-single')
  writeFileSync(path.join(store, 'overwrite.txt'), 'old')

  writeFileSync(
    archivePath,
    archive([
      {
        name: storeMember(workspace, freshRoot, 'sub/'),
        type: '5',
      },
      {
        name: storeMember(workspace, freshRoot, 'sub/nested.txt'),
        content: 'nested',
      },
      {
        name: storeMember(workspace, freshRoot, 'sub-link'),
        type: '2',
        link: 'sub',
      },
      {
        name: storeMember(workspace, store, 'overwrite.txt'),
        content: 'new',
      },
      {
        name: path.relative(workspace, singleFileRoot).replace(/\\/g, '/'),
        content: 'new-single',
      },
    ]),
  )

  await restoreValidatedCacheArchive(
    archivePath,
    'gzip',
    [freshRoot, store, singleFileRoot],
    workspace,
  )

  assert.equal(
    readFileSync(path.join(freshRoot, 'sub', 'nested.txt'), 'utf8'),
    'nested',
  )
  assert.equal(readlinkSync(path.join(freshRoot, 'sub-link')), 'sub')
  assert.equal(readFileSync(path.join(store, 'overwrite.txt'), 'utf8'), 'new')
  assert.equal(readFileSync(singleFileRoot, 'utf8'), 'new-single')
})
