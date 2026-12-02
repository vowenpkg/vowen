import assert from 'node:assert/strict'
import test from 'node:test'
import { crc32, deflateRawSync } from 'node:zlib'

import {
  createZipArchive,
  createZipEnd,
  createZipHeaders,
  extractZipArchive,
  ZIP_MAX_BYTES,
  ZIP_MAX_ENTRIES,
} from '../../../../.vowen/scripts/artifact/zip.mts'

function buildStoredEntryArchive(
  name: string,
  payload: Buffer,
  options?: {
    compressionMethod?: number
    declaredUncompressedSize?: number
    localExtra?: Buffer
  },
): Buffer {
  const nameBuf = Buffer.from(name, 'utf8')
  const localExtra = options?.localExtra ?? Buffer.alloc(0)
  const method = options?.compressionMethod ?? 0
  const declaredSize = options?.declaredUncompressedSize ?? payload.length
  const crc = crc32(payload)

  const local = Buffer.alloc(30 + nameBuf.length + localExtra.length)
  local.writeUInt32LE(0x04_03_4b_50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(0x08_00, 6)
  local.writeUInt16LE(method, 8)
  local.writeUInt32LE(crc, 14)
  local.writeUInt32LE(payload.length, 18)
  local.writeUInt32LE(declaredSize, 22)
  local.writeUInt16LE(nameBuf.length, 26)
  local.writeUInt16LE(localExtra.length, 28)
  nameBuf.copy(local, 30)
  localExtra.copy(local, 30 + nameBuf.length)

  const central = Buffer.alloc(46 + nameBuf.length)
  central.writeUInt32LE(0x02_01_4b_50, 0)
  central.writeUInt16LE(20, 4)
  central.writeUInt16LE(20, 6)
  central.writeUInt16LE(0x08_00, 8)
  central.writeUInt16LE(method, 10)
  central.writeUInt32LE(crc, 16)
  central.writeUInt32LE(payload.length, 20)
  central.writeUInt32LE(declaredSize, 24)
  central.writeUInt16LE(nameBuf.length, 28)
  central.writeUInt32LE(0, 42)
  nameBuf.copy(central, 46)

  const centralOffset = local.length + payload.length
  const end = createZipEnd({
    entries: 1,
    centralSize: central.length,
    centralOffset,
  })
  return Buffer.concat([local, payload, central, end])
}

test('createZipHeaders emits classic local and central headers and validates bounds', () => {
  const { local, central } = createZipHeaders({
    name: 'dir/hello-utf8-✓.txt',
    crc: 0x12_34_56_78,
    compressedSize: 42,
    uncompressedSize: 100,
    offset: 512,
  })

  const nameLen = Buffer.byteLength('dir/hello-utf8-✓.txt', 'utf8')
  assert.equal(local.length, 30 + nameLen)
  assert.equal(local.readUInt32LE(0), 0x04_03_4b_50)
  assert.equal(local.readUInt16LE(4), 20)
  assert.equal(local.readUInt16LE(6), 0x08_00)
  assert.equal(local.readUInt16LE(8), 8)
  assert.equal(local.readUInt32LE(14), 0x12_34_56_78)
  assert.equal(local.readUInt32LE(18), 42)
  assert.equal(local.readUInt32LE(22), 100)
  assert.equal(local.readUInt16LE(26), nameLen)
  assert.equal(local.subarray(30).toString('utf8'), 'dir/hello-utf8-✓.txt')

  assert.equal(central.length, 46 + nameLen)
  assert.equal(central.readUInt32LE(0), 0x02_01_4b_50)
  assert.equal(central.readUInt16LE(4), 20)
  assert.equal(central.readUInt16LE(6), 20)
  assert.equal(central.readUInt16LE(8), 0x08_00)
  assert.equal(central.readUInt16LE(10), 8)
  assert.equal(central.readUInt32LE(16), 0x12_34_56_78)
  assert.equal(central.readUInt32LE(20), 42)
  assert.equal(central.readUInt32LE(24), 100)
  assert.equal(central.readUInt16LE(28), nameLen)
  assert.equal(central.readUInt32LE(42), 512)
  assert.equal(central.subarray(46).toString('utf8'), 'dir/hello-utf8-✓.txt')

  assert.throws(
    () =>
      createZipHeaders({
        name: 'a'.repeat(0x1_00_00),
        crc: 0,
        compressedSize: 0,
        uncompressedSize: 0,
        offset: 0,
      }),
    RangeError,
  )

  for (const bad of [-1, 1.5, Number.NaN, ZIP_MAX_BYTES + 1]) {
    assert.throws(
      () =>
        createZipHeaders({
          name: 'a.txt',
          crc: 0,
          compressedSize: bad,
          uncompressedSize: 0,
          offset: 0,
        }),
      RangeError,
    )
    assert.throws(
      () =>
        createZipHeaders({
          name: 'a.txt',
          crc: 0,
          compressedSize: 0,
          uncompressedSize: bad,
          offset: 0,
        }),
      RangeError,
    )
    assert.throws(
      () =>
        createZipHeaders({
          name: 'a.txt',
          crc: 0,
          compressedSize: 0,
          uncompressedSize: 0,
          offset: bad,
        }),
      RangeError,
    )
  }
})

test('createZipEnd emits 22-byte EOCD and validates archive limits', () => {
  const eocd = createZipEnd({
    entries: 3,
    centralSize: 150,
    centralOffset: 1024,
  })
  assert.equal(eocd.length, 22)
  assert.equal(eocd.readUInt32LE(0), 0x06_05_4b_50)
  assert.equal(eocd.readUInt16LE(8), 3)
  assert.equal(eocd.readUInt16LE(10), 3)
  assert.equal(eocd.readUInt32LE(12), 150)
  assert.equal(eocd.readUInt32LE(16), 1024)

  for (const entries of [-1, 1.5, ZIP_MAX_ENTRIES + 1]) {
    assert.throws(
      () =>
        createZipEnd({
          entries,
          centralSize: 0,
          centralOffset: 0,
        }),
      RangeError,
    )
  }

  assert.throws(
    () =>
      createZipEnd({
        entries: 1,
        centralSize: -1,
        centralOffset: 0,
      }),
    RangeError,
  )
  assert.throws(
    () =>
      createZipEnd({
        entries: 1,
        centralSize: 100,
        centralOffset: ZIP_MAX_BYTES - 50,
      }),
    RangeError,
  )
})

test('createZipArchive and extractZipArchive round-trip empty, single, multi, and binary entries deterministically', () => {
  assert.deepEqual(extractZipArchive(createZipArchive([])), [])

  const entries = [
    { name: 'empty.txt', data: Buffer.alloc(0) },
    { name: 'nested/hello.txt', data: Buffer.from('hello world\n', 'utf8') },
    {
      name: 'binary/bytes-✓.bin',
      data: Buffer.from([0, 1, 2, 255, 128, 64, 32]),
    },
  ]
  const archiveA = createZipArchive(entries)
  const archiveB = createZipArchive(entries)
  assert.deepEqual(archiveA, archiveB)

  const extracted = extractZipArchive(archiveA)
  assert.equal(extracted.length, entries.length)
  for (let i = 0; i < entries.length; i += 1) {
    assert.equal(extracted[i]!.name, entries[i]!.name)
    assert.deepEqual(extracted[i]!.data, entries[i]!.data)
  }
})

test('extractZipArchive handles store method, local extra fields, and trailing EOCD comments', () => {
  const payload = Buffer.from('stored-content', 'utf8')
  const baseArchive = buildStoredEntryArchive('stored.txt', payload, {
    compressionMethod: 0,
    localExtra: Buffer.from([1, 2, 3, 4]),
  })
  const comment = Buffer.alloc(100, 0x41)
  baseArchive.writeUInt16LE(comment.length, baseArchive.length - 2)
  const withComment = Buffer.concat([baseArchive, comment])

  const extracted = extractZipArchive(withComment)
  assert.equal(extracted.length, 1)
  assert.equal(extracted[0]!.name, 'stored.txt')
  assert.deepEqual(extracted[0]!.data, payload)
})

test('extractZipArchive rejects missing EOCD, corrupt central headers, and unsupported compression', () => {
  assert.throws(() => extractZipArchive(Buffer.alloc(10)), /not a readable zip/)
  assert.throws(
    () => extractZipArchive(Buffer.alloc(70_000)),
    /not a readable zip/,
  )

  const valid = createZipArchive([
    { name: 'a.txt', data: Buffer.from('abc', 'utf8') },
  ])
  const corruptCentral = Buffer.from(valid)
  const centralOffset = corruptCentral.readUInt32LE(corruptCentral.length - 6)
  corruptCentral.writeUInt32LE(0xde_ad_be_ef, centralOffset)
  assert.throws(
    () => extractZipArchive(corruptCentral),
    /corrupt central directory/,
  )

  const unsupported = buildStoredEntryArchive(
    'bad.bin',
    Buffer.from('payload', 'utf8'),
    { compressionMethod: 99 },
  )
  assert.throws(
    () => extractZipArchive(unsupported),
    /unsupported compression.*method 99/,
  )
})

test('extractZipArchive validates and enforces ZipExtractionLimits', () => {
  const archive = createZipArchive([
    { name: 'first.txt', data: Buffer.from('12345', 'utf8') },
    { name: 'second.txt', data: Buffer.from('678901', 'utf8') },
  ])

  for (const badLimit of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(
      () => extractZipArchive(archive, { maxArchiveBytes: badLimit }),
      /Invalid ZIP limit/,
    )
    assert.throws(
      () => extractZipArchive(archive, { maxEntries: badLimit }),
      /Invalid ZIP limit/,
    )
    assert.throws(
      () => extractZipArchive(archive, { maxEntryBytes: badLimit }),
      /Invalid ZIP limit/,
    )
    assert.throws(
      () => extractZipArchive(archive, { maxTotalBytes: badLimit }),
      /Invalid ZIP limit/,
    )
  }

  assert.throws(
    () => extractZipArchive(archive, { maxArchiveBytes: archive.length - 1 }),
    /ZIP extraction limit exceeded/,
  )
  assert.throws(
    () => extractZipArchive(archive, { maxEntries: 1 }),
    /ZIP extraction limit exceeded/,
  )
  assert.throws(
    () => extractZipArchive(archive, { maxEntryBytes: 5 }),
    /ZIP extraction limit exceeded/,
  )
  assert.throws(
    () => extractZipArchive(archive, { maxTotalBytes: 10 }),
    /ZIP extraction limit exceeded/,
  )

  const passed = extractZipArchive(archive, {
    maxArchiveBytes: archive.length,
    maxEntries: 2,
    maxEntryBytes: 6,
    maxTotalBytes: 11,
  })
  assert.equal(passed.length, 2)

  // Deflate entry whose central header lies uncompressedSize=0 while actual inflated data is 1 byte,
  // hitting post-inflate checkZipExtractionSize when maxEntryBytes is 0.
  const oneByte = Buffer.from('x', 'utf8')
  const oneByteZip = createZipArchive([{ name: 'lie.txt', data: oneByte }])
  const oneByteCentral = oneByteZip.readUInt32LE(oneByteZip.length - 6)
  oneByteZip.writeUInt32LE(0, oneByteCentral + 24)
  assert.throws(
    () => extractZipArchive(oneByteZip, { maxEntryBytes: 0 }),
    /ZIP extraction limit exceeded/,
  )

  // Stored entry whose central header lies uncompressedSize=0 while compressedSize is 5.
  const storedLie = buildStoredEntryArchive(
    'stored-lie.txt',
    Buffer.from('hello', 'utf8'),
    { compressionMethod: 0, declaredUncompressedSize: 0 },
  )
  assert.throws(
    () => extractZipArchive(storedLie, { maxEntryBytes: 2 }),
    /ZIP extraction limit exceeded/,
  )

  // Deflate zip-bomb exceeding maxOutputLength inside inflateRawSync.
  const bombData = deflateRawSync(Buffer.alloc(1024, 0x61))
  const bomb = buildStoredEntryArchive('bomb.txt', bombData, {
    compressionMethod: 8,
    declaredUncompressedSize: 1,
  })
  assert.throws(() => extractZipArchive(bomb, { maxEntryBytes: 10 }))
})
