import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { gzipSync, zstdCompressSync } from 'node:zlib'

import {
  ArchiveReader,
  decodeLongName,
  entryType,
  headerRecord,
  isArchiveRootEntry,
  parsePax,
  paxSize,
  readExtension,
  readMember,
  scanCacheTar,
  setPax,
  tarNumber,
  textField,
  verifyHeader,
  writeFileBody,
  type ExtensionState,
} from '../../../../../.vowen/scripts/cache/archive/read-tar.mts'

const BLOCK = 512

function withTempDir(t: { after(callback: () => void): void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-read-tar-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeOctal(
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

function finalizeChecksum(header: Buffer, signed = false): Buffer {
  header.fill(0x20, 148, 156)
  let sum = 0
  for (const byte of header) {
    sum += signed && byte > 127 ? byte - 256 : byte
  }
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
  return header
}

function makeHeader(options: {
  link?: string
  magic?: string
  mode?: number
  name: string
  prefix?: string
  signed?: boolean
  size?: number
  type?: string | number
}): Buffer {
  const header = Buffer.alloc(BLOCK)
  header.write(options.name, 0, 100, 'utf8')
  writeOctal(header, 100, 8, options.mode ?? 0o644)
  writeOctal(header, 108, 8, 0)
  writeOctal(header, 116, 8, 0)
  writeOctal(header, 124, 12, options.size ?? 0)
  writeOctal(header, 136, 12, 1)
  if (typeof options.type === 'number') {
    header[156] = options.type
  } else {
    const typeChar = options.type ?? '0'
    header[156] = typeChar.length > 0 ? typeChar.charCodeAt(0) : 0
  }
  if (options.link) {
    header.write(options.link, 157, 100, 'utf8')
  }
  header.write(options.magic ?? 'ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  if (options.prefix) {
    header.write(options.prefix, 345, 155, 'utf8')
  }
  return finalizeChecksum(header, options.signed)
}

function makeTarEntry(options: {
  body?: Buffer | string
  link?: string
  magic?: string
  mode?: number
  name: string
  prefix?: string
  type?: string | number
}): Buffer {
  const data =
    typeof options.body === 'string'
      ? Buffer.from(options.body)
      : (options.body ?? Buffer.alloc(0))
  const header = makeHeader({ ...options, size: data.length })
  const padded = Buffer.alloc(Math.ceil(data.length / BLOCK) * BLOCK)
  data.copy(padded)
  return Buffer.concat([header, padded])
}

function paxLine(key: string, value: string): Buffer {
  const body = `${key}=${value}\n`
  let length = body.length + 2
  for (;;) {
    const line = `${length} ${body}`
    if (line.length === length) {
      return Buffer.from(line)
    }
    length = line.length
  }
}

async function* chunks(items: readonly Buffer[]): AsyncIterable<Buffer> {
  for (const item of items) {
    yield item
  }
}

function emptyState(): ExtensionState {
  return {
    global: new Map<string, string>(),
    local: new Map<string, string>(),
    metadataBytes: 0,
  }
}

test('ArchiveReader some, exact, skip, and finishZeroPadding', async () => {
  const reader = new ArchiveReader(
    chunks([
      Buffer.alloc(0),
      Buffer.from('hello '),
      Buffer.from('world!'),
      Buffer.alloc(1024),
    ]),
  )

  assert.deepEqual(await reader.exact(0), Buffer.alloc(0))
  assert.deepEqual(await reader.some(3), Buffer.from('hel'))
  assert.deepEqual(await reader.exact(9), Buffer.from('lo world!'))
  await reader.skip(0)
  await reader.skip(512)
  await reader.finishZeroPadding()
  assert.deepEqual(await reader.some(10), Buffer.alloc(0))
  assert.equal(await reader.exact(4, true), undefined)

  const single = new ArchiveReader(chunks([Buffer.from('abcd')]))
  assert.deepEqual(await single.exact(4), Buffer.from('abcd'))

  const empty = new ArchiveReader(chunks([]))
  await assert.rejects(() => empty.exact(4), /Cache archive is truncated/)

  const partial = new ArchiveReader(chunks([Buffer.from('ab')]))
  await assert.rejects(
    () => partial.exact(4, true),
    /Cache archive is truncated/,
  )

  const shortSkip = new ArchiveReader(chunks([Buffer.from('ab')]))
  await assert.rejects(() => shortSkip.skip(10), /Cache archive is truncated/)

  const trailing = new ArchiveReader(chunks([Buffer.from([0, 0, 1, 0])]))
  await assert.rejects(
    () => trailing.finishZeroPadding(),
    /Cache archive contains data after its end marker/,
  )
})

test('textField decodes NUL-terminated, full-length, and rejects invalid UTF-8', () => {
  const buf = Buffer.alloc(10)
  buf.write('abc\0extra', 0, 'utf8')
  assert.equal(textField(buf, 0, 10), 'abc')

  const full = Buffer.from('abcdefghij')
  assert.equal(textField(full, 0, 10), 'abcdefghij')

  const badUtf8 = Buffer.from([0xff, 0xfe, 0x00])
  assert.throws(
    () => textField(badUtf8, 0, 3),
    /Cache archive contains an invalid UTF-8 path/,
  )
})

test('tarNumber parses octal and base-256 and rejects invalid or huge values', () => {
  assert.equal(tarNumber(Buffer.from('000644\0 '), 'mode'), 0o644)
  assert.equal(tarNumber(Buffer.from('\0\0\0\0'), 'mode'), 0)

  const base256 = Buffer.from([0x80, 0, 0, 0, 0, 0, 0x01, 0x00])
  assert.equal(tarNumber(base256, 'size'), 256)

  assert.throws(
    () => tarNumber(Buffer.from([0xc0, 0, 0, 0]), 'size'),
    /Cache archive has a negative size/,
  )

  assert.throws(
    () =>
      tarNumber(
        Buffer.from([0x80, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
        'size',
      ),
    /Cache archive size is too large/,
  )

  assert.throws(
    () => tarNumber(Buffer.from('notoctal'), 'mode'),
    /Cache archive has an invalid mode/,
  )

  assert.throws(
    () => tarNumber(Buffer.from('77777777777777777777'), 'size'),
    /Cache archive size is too large/,
  )
})

test('verifyHeader validates unsigned, signed, and malformed checksums', () => {
  const valid = makeHeader({ name: 'file.txt' })
  verifyHeader(valid)

  const highByte = makeHeader({ name: '\x80\x81', signed: true })
  verifyHeader(highByte)

  const badFormat = Buffer.from(valid)
  badFormat.write('zzzzzz\0 ', 148, 8, 'ascii')
  assert.throws(
    () => verifyHeader(badFormat),
    /Cache archive has an invalid header checksum/,
  )

  const badSum = Buffer.from(valid)
  badSum[0] = badSum[0]! ^ 1
  assert.throws(
    () => verifyHeader(badSum),
    /Cache archive header checksum does not match/,
  )
})

test('parsePax parses multiple records and rejects malformed metadata', () => {
  const combined = Buffer.concat([
    paxLine('path', 'a/b.txt'),
    paxLine('size', '42'),
  ])
  const parsed = parsePax(combined)
  assert.equal(parsed.get('path'), 'a/b.txt')
  assert.equal(parsed.get('size'), '42')

  assert.throws(
    () => parsePax(Buffer.from('nospace')),
    /Cache archive has malformed PAX metadata\./,
  )
  assert.throws(
    () => parsePax(Buffer.from('abc k=v\n')),
    /Cache archive has malformed PAX metadata length/,
  )
  assert.throws(
    () => parsePax(Buffer.from('3 k=v\n')),
    /Cache archive has malformed PAX metadata length/,
  )
  assert.throws(
    () => parsePax(Buffer.from('99 k=v\n')),
    /Cache archive has malformed PAX metadata length/,
  )
  assert.throws(
    () => parsePax(Buffer.from('6 k=vX')),
    /Cache archive has malformed PAX metadata terminator/,
  )
  assert.throws(
    () => parsePax(Buffer.from('5 ab\n')),
    /Cache archive has malformed PAX key\/value data/,
  )
  assert.throws(
    () => parsePax(Buffer.from('6 =ab\n')),
    /Cache archive has malformed PAX key\/value data/,
  )
  assert.throws(
    () =>
      parsePax(Buffer.concat([Buffer.from('6 k='), Buffer.from([0xff, 0x0a])])),
    /Cache archive has invalid PAX text/,
  )
  assert.throws(
    () =>
      parsePax(Buffer.concat([Buffer.from('6 k='), Buffer.from([0x00, 0x0a])])),
    /Cache archive has invalid PAX text/,
  )
  assert.throws(
    () => parsePax(paxLine('GNU.sparse.size', '100')),
    /Sparse cache archive entries are unsupported/,
  )
})

test('paxSize, headerRecord, entryType, isArchiveRootEntry, setPax, decodeLongName', () => {
  assert.equal(paxSize(undefined, 12), 12)
  assert.equal(paxSize('99', 12), 99)
  assert.throws(() => paxSize('-5', 0), /Cache archive has an invalid PAX size/)
  assert.throws(
    () => paxSize('9007199254740992', 0),
    /Cache archive PAX size is too large/,
  )

  const gnuHeader = makeHeader({
    name: 'file.txt',
    prefix: 'dir',
    magic: 'ustar ',
    type: 0,
  })
  const parsed = headerRecord(gnuHeader)
  assert.equal(parsed.name, 'dir/file.txt')
  assert.equal(parsed.type, '')

  const badMagic = makeHeader({ name: 'file.txt', magic: 'badmag' })
  assert.throws(
    () => headerRecord(badMagic),
    /Cache archive header is not POSIX USTAR format/,
  )

  assert.equal(entryType(''), 'file')
  assert.equal(entryType('0'), 'file')
  assert.equal(entryType('7'), 'file')
  assert.equal(entryType('5'), 'directory')
  assert.equal(entryType('2'), 'symlink')
  assert.equal(entryType('1'), 'hardlink')
  assert.throws(() => entryType('3'), /Unsupported cache archive entry type/)

  assert.equal(
    isArchiveRootEntry({ name: '', size: 0, type: 'file', mode: 0 }),
    true,
  )
  assert.equal(
    isArchiveRootEntry({ name: '.', size: 0, type: 'directory', mode: 0o755 }),
    true,
  )
  assert.equal(
    isArchiveRootEntry({ name: './', size: 0, type: 'directory', mode: 0o755 }),
    true,
  )
  assert.equal(
    isArchiveRootEntry({
      name: 'dist',
      size: 0,
      type: 'directory',
      mode: 0o755,
    }),
    false,
  )

  const state = emptyState()
  setPax(state, new Map([['g', '1']]), true)
  setPax(state, new Map([['l', '2']]), false)
  assert.equal(state.global.get('g'), '1')
  assert.equal(state.local.get('l'), '2')

  assert.equal(decodeLongName(Buffer.from('long/name\n\0extra')), 'long/name')
  assert.throws(
    () => decodeLongName(Buffer.from('\0')),
    /Cache archive has an invalid GNU long name/,
  )
  assert.throws(
    () => decodeLongName(Buffer.from([0xff, 0x0a])),
    /Cache archive has an invalid GNU long name/,
  )
})

test('readExtension, writeFileBody, and readMember enforce limits and decode entries', async t => {
  const dir = withTempDir(t)

  const state = emptyState()
  const nonExt = headerRecord(makeHeader({ name: 'a', type: '0' }))
  assert.equal(
    await readExtension(new ArchiveReader(chunks([])), nonExt, state),
    false,
  )

  const tooBigExt = headerRecord(
    makeHeader({ name: 'x', type: 'x', size: 1024 * 1024 + 1 }),
  )
  await assert.rejects(
    () => readExtension(new ArchiveReader(chunks([])), tooBigExt, emptyState()),
    /Cache archive metadata is too large/,
  )

  const nearTotalState = emptyState()
  nearTotalState.metadataBytes = 64 * 1024 * 1024
  const oneByteExt = headerRecord(makeHeader({ name: 'x', type: 'x', size: 1 }))
  await assert.rejects(
    () =>
      readExtension(new ArchiveReader(chunks([])), oneByteExt, nearTotalState),
    /Cache archive contains too much metadata/,
  )

  const largeBlob = path.join(dir, 'large.bin')
  const largePayload = Buffer.alloc(70 * 1024, 0x61)
  const paddedLarge = Buffer.alloc(
    Math.ceil(largePayload.length / BLOCK) * BLOCK,
  )
  largePayload.copy(paddedLarge)
  await writeFileBody(
    new ArchiveReader(
      chunks([paddedLarge.subarray(0, 1000), paddedLarge.subarray(1000)]),
    ),
    largePayload.length,
    largeBlob,
  )
  assert.deepEqual(readFileSync(largeBlob), largePayload)

  await assert.rejects(
    () =>
      writeFileBody(
        new ArchiveReader(chunks([Buffer.from('abc')])),
        10,
        path.join(dir, 'trunc.bin'),
      ),
    /Cache archive is truncated inside a file entry/,
  )

  await assert.rejects(
    () =>
      readMember(
        new ArchiveReader(chunks([])),
        headerRecord(makeHeader({ name: '', type: '0', size: 5 })),
        emptyState(),
        dir,
        0,
      ),
    /Cache archive file entry has an empty path/,
  )

  const pathLimitState = emptyState()
  pathLimitState.metadataBytes = 64 * 1024 * 1024
  await assert.rejects(
    () =>
      readMember(
        new ArchiveReader(chunks([])),
        headerRecord(makeHeader({ name: 'a', type: '0', size: 0 })),
        pathLimitState,
        dir,
        1,
      ),
    /Cache archive contains too much path metadata/,
  )

  await assert.rejects(
    () =>
      readMember(
        new ArchiveReader(chunks([])),
        headerRecord(makeHeader({ name: 'dir', type: '5', size: 5 })),
        emptyState(),
        dir,
        2,
      ),
    /Non-file cache archive entry has a nonzero size/,
  )
})

test('scanCacheTar reads gzip and zstd archives with PAX and GNU extensions', async t => {
  const dir = withTempDir(t)
  const longFileName = `${'a'.repeat(110)}/file.txt`
  const longLinkTarget = `${'b'.repeat(110)}/target.txt`

  const rawTar = Buffer.concat([
    makeTarEntry({ name: '', type: '0' }),
    makeTarEntry({ name: '.', type: '5', mode: 0o755 }),
    makeTarEntry({ name: './', type: '5', mode: 0o755 }),
    makeTarEntry({
      name: 'PaxGlobals',
      type: 'g',
      body: paxLine('comment', 'global'),
    }),
    makeTarEntry({
      name: 'PaxHeader',
      type: 'x',
      body: Buffer.concat([
        paxLine('path', 'dist/pax-file.txt'),
        paxLine('size', '5'),
      ]),
    }),
    makeTarEntry({ name: 'ignored', type: '0', body: 'hello' }),
    makeTarEntry({ name: 'LongName', type: 'L', body: `${longFileName}\0` }),
    makeTarEntry({
      name: 'LongLink',
      type: 'K',
      body: `${longLinkTarget}\0`,
    }),
    makeTarEntry({ name: 'short', link: 'short-link', type: '2', mode: 0o777 }),
    makeTarEntry({ name: 'dist/hard', link: 'dist/pax-file.txt', type: '1' }),
    Buffer.alloc(1536),
  ])

  const gzPath = path.join(dir, 'cache.tgz')
  writeFileSync(gzPath, gzipSync(rawTar))
  const gzBlobs = path.join(dir, 'blobs-gz')
  const gzRecords = await scanCacheTar(gzPath, 'gzip', gzBlobs)
  assert.equal(gzRecords.length, 3)
  assert.equal(gzRecords[0]?.name, 'dist/pax-file.txt')
  assert.equal(readFileSync(gzRecords[0]!.blob!, 'utf8'), 'hello')
  assert.equal(gzRecords[1]?.name, longFileName)
  assert.equal(gzRecords[1]?.linkPath, longLinkTarget)
  assert.equal(gzRecords[1]?.type, 'symlink')
  assert.equal(gzRecords[2]?.type, 'hardlink')
  assert.equal(gzRecords[2]?.linkPath, 'dist/pax-file.txt')

  const zstPath = path.join(dir, 'cache.tzst')
  writeFileSync(zstPath, zstdCompressSync(rawTar))
  const zstBlobs = path.join(dir, 'blobs-zst')
  const zstRecords = await scanCacheTar(zstPath, 'zstd-without-long', zstBlobs)
  assert.equal(zstRecords.length, 3)
  assert.equal(zstRecords[0]?.name, 'dist/pax-file.txt')
})

test('scanCacheTar rejects structural errors and trailing incomplete metadata', async t => {
  const dir = withTempDir(t)

  const singleZeroBeforeEntry = Buffer.concat([
    Buffer.alloc(BLOCK),
    makeTarEntry({ name: 'dist/a.txt', body: 'ok' }),
    Buffer.alloc(1024),
  ])
  const p1 = path.join(dir, 'single-zero.tgz')
  writeFileSync(p1, gzipSync(singleZeroBeforeEntry))
  await assert.rejects(
    () => scanCacheTar(p1, 'gzip', path.join(dir, 'b1')),
    /Cache archive has a single zero block before another entry/,
  )

  const missingEndMarker = Buffer.concat([
    makeTarEntry({ name: 'dist/a.txt', body: 'ok' }),
    Buffer.alloc(BLOCK),
  ])
  const p2 = path.join(dir, 'missing-end.tgz')
  writeFileSync(p2, gzipSync(missingEndMarker))
  await assert.rejects(
    () => scanCacheTar(p2, 'gzip', path.join(dir, 'b2')),
    /Cache archive is missing its end marker/,
  )

  const incompleteMeta = Buffer.concat([
    makeTarEntry({
      name: 'PaxHeader',
      type: 'x',
      body: paxLine('path', 'orphan'),
    }),
    Buffer.alloc(1024),
  ])
  const p3 = path.join(dir, 'incomplete-meta.tgz')
  writeFileSync(p3, gzipSync(incompleteMeta))
  await assert.rejects(
    () => scanCacheTar(p3, 'gzip', path.join(dir, 'b3')),
    /Cache archive ends with incomplete metadata/,
  )
})
