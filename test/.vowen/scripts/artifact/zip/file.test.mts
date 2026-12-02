import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  promises as fsPromises,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'

const MOCK_KEY = Symbol.for('vowen.test.zipFileMocks')
const mockState: { oversizedDeflate: boolean } = { oversizedDeflate: false }
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === 'node:zlib' &&
      context.parentURL?.endsWith('/.vowen/scripts/artifact/zip/file.mts')
    ) {
      return {
        url: 'mock:zip-file-zlib',
        shortCircuit: true,
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:zip-file-zlib') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realZlib from 'node:zlib'
          import { Transform } from 'node:stream'
          export const crc32 = realZlib.crc32
          export function createDeflateRaw(options) {
            const state = globalThis[Symbol.for('vowen.test.zipFileMocks')]
            if (state?.oversizedDeflate) {
              const bigChunk = Buffer.alloc(64 * 1024 * 1024)
              return new Transform({
                transform(chunk, _encoding, callback) {
                  void chunk
                  for (let i = 0; i < 68; i += 1) {
                    this.push(bigChunk)
                  }
                  callback()
                },
              })
            }
            return realZlib.createDeflateRaw(options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { extractZipArchive, ZIP_MAX_BYTES, ZIP_MAX_ENTRIES } =
  await import('../../../../../.vowen/scripts/artifact/zip.mts')
const { createZipFile } =
  await import('../../../../../.vowen/scripts/artifact/zip/file.mts')

test.after(() => {
  hooks.deregister()
})

test('createZipFile writes empty, zero-byte, and multi-chunk files and returns exact size and sha256', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-zip-file-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const emptyDest = path.join(dir, 'empty.zip')
  const emptyResult = await createZipFile([], emptyDest)
  const emptyBytes = readFileSync(emptyDest)
  assert.equal(emptyResult.sizeBytes, emptyBytes.length)
  assert.equal(
    emptyResult.sha256,
    crypto.createHash('sha256').update(emptyBytes).digest('hex'),
  )
  assert.deepEqual(extractZipArchive(emptyBytes), [])

  const emptySrc = path.join(dir, 'zero.txt')
  const smallSrc = path.join(dir, 'small.txt')
  const largeSrc = path.join(dir, 'large.bin')
  writeFileSync(emptySrc, Buffer.alloc(0))
  writeFileSync(smallSrc, 'hello artifact\n', 'utf8')
  const largeData = crypto.randomBytes(150 * 1024)
  writeFileSync(largeSrc, largeData)

  const archiveDest = path.join(dir, 'bundle.zip')
  const result = await createZipFile(
    [
      { name: 'zero.txt', path: emptySrc, size: 0 },
      { name: 'nested/small.txt', path: smallSrc, size: 15 },
      { name: 'nested/large.bin', path: largeSrc, size: largeData.length },
    ],
    archiveDest,
  )

  const archiveBytes = readFileSync(archiveDest)
  assert.equal(result.sizeBytes, archiveBytes.length)
  assert.equal(
    result.sha256,
    crypto.createHash('sha256').update(archiveBytes).digest('hex'),
  )

  const extracted = extractZipArchive(archiveBytes)
  assert.equal(extracted.length, 3)
  assert.equal(extracted[0]!.name, 'zero.txt')
  assert.deepEqual(extracted[0]!.data, Buffer.alloc(0))
  assert.equal(extracted[1]!.name, 'nested/small.txt')
  assert.equal(extracted[1]!.data.toString('utf8'), 'hello artifact\n')
  assert.equal(extracted[2]!.name, 'nested/large.bin')
  assert.deepEqual(extracted[2]!.data, largeData)

  await assert.rejects(() => createZipFile([], archiveDest), /EEXIST/)
})

test('createZipFile rejects invalid entry names and archive size/count limits', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-zip-validate-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const src = path.join(dir, 'a.txt')
  writeFileSync(src, 'a', 'utf8')
  const dest = path.join(dir, 'out.zip')

  const invalidNames = [
    '',
    'a\\b.txt',
    'a\0b.txt',
    'C:foo.txt',
    'd:bar.txt',
    '/leading.txt',
    'trailing/',
    'a//b.txt',
    './dot.txt',
    'a/./b.txt',
    '../escape.txt',
    'a/../b.txt',
  ]
  for (const name of invalidNames) {
    await assert.rejects(
      () => createZipFile([{ name, path: src, size: 1 }], dest),
      /Invalid ZIP entry path/,
    )
  }

  await assert.rejects(
    () =>
      createZipFile(
        [
          { name: 'dup.txt', path: src, size: 1 },
          { name: 'dup.txt', path: src, size: 1 },
        ],
        dest,
      ),
    /Invalid ZIP entry path/,
  )

  await assert.rejects(
    () =>
      createZipFile(
        [{ name: 'a'.repeat(0x1_00_00), path: src, size: 1 }],
        dest,
      ),
    RangeError,
  )

  const tooManyEntries = Array.from(
    { length: ZIP_MAX_ENTRIES + 1 },
    (_, i) => ({
      name: `f${i}.txt`,
      path: src,
      size: 0,
    }),
  )
  await assert.rejects(
    () => createZipFile(tooManyEntries, dest),
    /ZIP inputs exceed supported limits/,
  )

  await assert.rejects(
    () =>
      createZipFile(
        [{ name: 'huge.bin', path: src, size: ZIP_MAX_BYTES }],
        dest,
      ),
    /ZIP inputs exceed supported limits/,
  )

  const longSegment = 'x'.repeat(60_000)
  const directoryOverflow = Array.from({ length: 300 }, (_, i) => ({
    name: `${i}/${longSegment}`,
    path: src,
    size: 0,
  }))
  await assert.rejects(
    () => createZipFile(directoryOverflow, dest),
    /ZIP inputs exceed supported limits/,
  )
})

test('createZipFile rejects directories, symlinks, and mismatched file sizes', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-zip-src-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const subDir = path.join(dir, 'subdir')
  mkdirSync(subDir)
  const regular = path.join(dir, 'file.txt')
  writeFileSync(regular, '12345', 'utf8')
  const link = path.join(dir, 'link.txt')
  symlinkSync(regular, link)

  await assert.rejects(
    () =>
      createZipFile(
        [{ name: 'subdir', path: subDir, size: statSync(subDir).size }],
        path.join(dir, 'dir.zip'),
      ),
    /Artifact source changed/,
  )

  await assert.rejects(
    () =>
      createZipFile(
        [{ name: 'file.txt', path: regular, size: 99 }],
        path.join(dir, 'size.zip'),
      ),
    /Artifact source changed/,
  )

  await assert.rejects(
    () =>
      createZipFile(
        [{ name: 'link.txt', path: link, size: 5 }],
        path.join(dir, 'link.zip'),
      ),
    /ELOOP/,
  )
})

test('createZipFile handles partial writes and rejects zero-byte writes while closing handles', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-zip-write-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const src = path.join(dir, 'data.txt')
  writeFileSync(src, 'partial write payload', 'utf8')

  const origOpen = fsPromises.open.bind(fsPromises)
  const partialDest = path.join(dir, 'partial.zip')
  t.mock.method(
    fsPromises,
    'open',
    async (
      filePath: Parameters<typeof fsPromises.open>[0],
      flags?: Parameters<typeof fsPromises.open>[1],
      mode?: Parameters<typeof fsPromises.open>[2],
    ) => {
      const handle = await origOpen(filePath, flags, mode)
      if (String(filePath) === partialDest) {
        const origWrite = handle.write.bind(handle)
        return new Proxy(handle, {
          get(target, prop, receiver) {
            if (prop === 'write') {
              return async (
                buffer: Buffer,
                offset: number,
                length: number,
                position: number,
              ) => {
                const chunkLen = Math.min(3, length)
                return await origWrite(buffer, offset, chunkLen, position)
              }
            }
            return Reflect.get(target, prop, receiver)
          },
        })
      }
      return handle
    },
  )

  const partialRes = await createZipFile(
    [{ name: 'data.txt', path: src, size: 21 }],
    partialDest,
  )
  const extracted = extractZipArchive(readFileSync(partialDest))
  assert.equal(extracted[0]!.data.toString('utf8'), 'partial write payload')
  assert.equal(partialRes.sizeBytes, readFileSync(partialDest).length)

  t.mock.restoreAll()

  const zeroDest = path.join(dir, 'zero-write.zip')
  let archiveClosed = false
  t.mock.method(
    fsPromises,
    'open',
    async (
      filePath: Parameters<typeof fsPromises.open>[0],
      flags?: Parameters<typeof fsPromises.open>[1],
      mode?: Parameters<typeof fsPromises.open>[2],
    ) => {
      const handle = await origOpen(filePath, flags, mode)
      if (String(filePath) === zeroDest) {
        return new Proxy(handle, {
          get(target, prop, receiver) {
            if (prop === 'write') {
              return async () => ({ bytesWritten: 0, buffer: Buffer.alloc(0) })
            }
            if (prop === 'close') {
              return async () => {
                archiveClosed = true
                await target.close()
              }
            }
            return Reflect.get(target, prop, receiver)
          },
        })
      }
      return handle
    },
  )

  await assert.rejects(
    () => createZipFile([{ name: 'data.txt', path: src, size: 21 }], zeroDest),
    /ZIP write stopped/,
  )
  assert.equal(archiveClosed, true)
})

test('createZipFile rejects source files that grow, shrink, or change timestamps mid-archive', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-zip-mutate-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const src = path.join(dir, 'mutating.txt')
  writeFileSync(src, '12345', 'utf8')
  const origOpen = fsPromises.open.bind(fsPromises)

  async function runMutatedCase(options: {
    chunks: Buffer[]
    afterStat: { size: number; mtimeMs: number; ctimeMs: number }
    destName: string
  }): Promise<void> {
    let sourceClosed = false
    const dest = path.join(dir, options.destName)
    t.mock.restoreAll()
    t.mock.method(
      fsPromises,
      'open',
      async (
        filePath: Parameters<typeof fsPromises.open>[0],
        flags?: Parameters<typeof fsPromises.open>[1],
        mode?: Parameters<typeof fsPromises.open>[2],
      ) => {
        const handle = await origOpen(filePath, flags, mode)
        if (String(filePath) === src) {
          let statCount = 0
          return {
            stat: async () => {
              statCount += 1
              const base = {
                isFile: () => true,
                size: 5,
                mtimeMs: 1000,
                ctimeMs: 1000,
              }
              if (statCount === 1) {
                return base
              }
              return { isFile: () => true, ...options.afterStat }
            },
            createReadStream: () => Readable.from(options.chunks),
            close: async () => {
              sourceClosed = true
              await handle.close()
            },
          } as unknown as fsPromises.FileHandle
        }
        return handle
      },
    )

    await assert.rejects(
      () => createZipFile([{ name: 'm.txt', path: src, size: 5 }], dest),
      /Artifact input grew while archiving|Artifact source changed/,
    )
    assert.equal(sourceClosed, true)
  }

  await runMutatedCase({
    chunks: [Buffer.from('123456', 'utf8')],
    afterStat: { size: 5, mtimeMs: 1000, ctimeMs: 1000 },
    destName: 'grew.zip',
  })
  await runMutatedCase({
    chunks: [Buffer.from('123', 'utf8')],
    afterStat: { size: 5, mtimeMs: 1000, ctimeMs: 1000 },
    destName: 'shrunk-stream.zip',
  })
  await runMutatedCase({
    chunks: [Buffer.from('12345', 'utf8')],
    afterStat: { size: 6, mtimeMs: 1000, ctimeMs: 1000 },
    destName: 'changed-size.zip',
  })
  await runMutatedCase({
    chunks: [Buffer.from('12345', 'utf8')],
    afterStat: { size: 5, mtimeMs: 2000, ctimeMs: 1000 },
    destName: 'changed-mtime.zip',
  })
  await runMutatedCase({
    chunks: [Buffer.from('12345', 'utf8')],
    afterStat: { size: 5, mtimeMs: 1000, ctimeMs: 2000 },
    destName: 'changed-ctime.zip',
  })
})

test('createZipFile rejects output exceeding 4 GiB limit', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-zip-4gb-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const src = path.join(dir, 'big.bin')
  writeFileSync(src, 'x', 'utf8')
  const dest = path.join(dir, 'big.zip')

  const fakeSize = ZIP_MAX_BYTES - 200
  mockState.oversizedDeflate = true
  t.after(() => {
    mockState.oversizedDeflate = false
  })

  t.mock.method(
    fsPromises,
    'open',
    async (filePath: Parameters<typeof fsPromises.open>[0]) => {
      if (String(filePath) === src) {
        return {
          stat: async () => ({
            isFile: () => true,
            size: fakeSize,
            mtimeMs: 1000,
            ctimeMs: 1000,
          }),
          createReadStream: () => Readable.from([Buffer.from('x')]),
          close: async () => {},
        } as unknown as fsPromises.FileHandle
      }
      return {
        write: async (buffer: Buffer, _offset: number, length: number) => ({
          bytesWritten: length,
          buffer,
        }),
        close: async () => {},
      } as unknown as fsPromises.FileHandle
    },
  )

  await assert.rejects(
    () => createZipFile([{ name: 'big.bin', path: src, size: fakeSize }], dest),
    /ZIP output exceeds 4 GiB/,
  )
})
