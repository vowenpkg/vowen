import { gzipSync } from 'node:zlib'
import { afterEach, expect, it, vi } from 'vitest'
import {
  gunzipBytes,
  readNpmTarballEntries,
  readNpmTarballManifest,
} from '../../../packages/pasta/src/eco/npm/registry/tarball/browser.mts'
import {
  readNumber,
  readPaxPath,
} from '../../../packages/pasta/src/eco/npm/registry/tarball/shared.mts'

afterEach(() => vi.unstubAllGlobals())

interface FixtureEntry {
  name: string
  body: string
  type?: string
}

// Independent ustar fixture writer: fixed-size fields, checksum and 512-byte padding.
function tar(entries: FixtureEntry[]): Uint8Array {
  const chunks: Buffer[] = []
  for (const entry of entries) {
    const body = Buffer.from(entry.body)
    const header = Buffer.alloc(512)
    header.write(entry.name, 0, 100)
    header.write('0000644\0', 100)
    header.write('0000000\0', 108)
    header.write('0000000\0', 116)
    header.write(body.length.toString(8).padStart(11, '0') + '\0', 124)
    header.write('00000000000\0', 136)
    header.fill(32, 148, 156)
    header.write(entry.type ?? '0', 156)
    header.write('ustar\0', 257)
    header.write('00', 263)
    const checksum = header.reduce((sum, value) => sum + value, 0)
    header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148)
    chunks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512))
  }
  return new Uint8Array(Buffer.concat([...chunks, Buffer.alloc(1024)]))
}
const archive = (entries: FixtureEntry[]) =>
  new Uint8Array(gzipSync(tar(entries)))
function paxPath(name: string): string {
  const body = 'path=' + name + '\n'
  let length = body.length + 2
  for (;;) {
    const record = length + ' ' + body
    if (record.length === length) {
      return record
    }
    length = record.length
  }
}

it('gunzips genuine gzip bytes and reads complete manifest and module contents', async () => {
  const entries = [
    {
      name: 'package/package.json',
      body: '{"name":"@example/pkg","version":"1.2.3"}',
    },
    { name: 'package/lib/index.mjs', body: 'export const answer = 42\n' },
  ]
  const bytes = archive(entries)
  expect(await gunzipBytes(bytes)).toEqual(tar(entries))
  const files = await readNpmTarballEntries(bytes)
  expect(files.map(file => file.name)).toEqual([
    'package.json',
    'lib/index.mjs',
  ])
  expect(new TextDecoder().decode(files[1].bytes)).toBe(
    'export const answer = 42\n',
  )
  expect(await readNpmTarballManifest(bytes)).toEqual({
    name: '@example/pkg',
    version: '1.2.3',
  })
  expect((await readNpmTarballEntries(bytes, { strip: 0 }))[0].name).toBe(
    'package/package.json',
  )
})

it.each(['not JSON', 'null', '12', '"a string"'])(
  'returns absence for an invalid manifest value %j',
  async body => {
    expect(
      await readNpmTarballManifest(
        archive([{ name: 'package/package.json', body }]),
      ),
    ).toBeUndefined()
  },
)
it('returns absence when no manifest is present', async () => {
  expect(
    await readNpmTarballManifest(
      archive([{ name: 'package/README.md', body: 'readme' }]),
    ),
  ).toBeUndefined()
})

it('rejects corrupt gzip and names an unavailable decompression capability', async () => {
  await expect(
    gunzipBytes(new Uint8Array([0x1f, 0x8b, 0x08, 0])),
  ).rejects.toBeInstanceOf(Error)
  await expect(readNpmTarballEntries(new Uint8Array([1, 2]))).rejects.toThrow(
    'not the gzip magic',
  )
  vi.stubGlobal('DecompressionStream', undefined)
  await expect(gunzipBytes(new Uint8Array())).rejects.toThrow(
    'has no DecompressionStream',
  )
})

it('reads GNU and pax extended names and rejects a NUL introduced through a pax name', async () => {
  const long = 'package/' + 'a'.repeat(120) + '.txt'
  const gnu = archive([
    { name: '././@LongLink', type: 'L', body: long + '\0' },
    { name: 'short', body: 'GNU content' },
  ])
  const files = await readNpmTarballEntries(gnu)
  expect(files[0].name).toBe('a'.repeat(120) + '.txt')
  expect(new TextDecoder().decode(files[0].bytes)).toBe('GNU content')
  const pax = archive([
    { name: 'pax', type: 'x', body: paxPath('package/pax.txt') },
    { name: 'short', body: 'pax content' },
  ])
  expect((await readNpmTarballEntries(pax))[0].name).toBe('pax.txt')
  const invalid = archive([
    { name: 'pax', type: 'X', body: paxPath('package/bad\0name') },
    { name: 'short', body: '' },
  ])
  await expect(readNpmTarballEntries(invalid)).rejects.toThrow(
    'Invalid null byte',
  )
})

it('validates entry types and extraction limits before returning file bytes', async () => {
  for (const type of ['1', '2']) {
    await expect(
      readNpmTarballEntries(
        archive([{ name: 'package/link', type, body: '' }]),
      ),
    ).rejects.toThrow('Symlink or hardlink')
  }
  const bytes = archive([
    { name: 'package/a', body: '1234' },
    { name: 'package/b', body: '5678' },
  ])
  await expect(readNpmTarballEntries(bytes, { maxEntries: 1 })).rejects.toThrow(
    'too many entries',
  )
  await expect(
    readNpmTarballEntries(bytes, { maxFileSize: 3 }),
  ).rejects.toThrow('File size exceeds limit')
  await expect(
    readNpmTarballEntries(bytes, { maxTotalSize: 7 }),
  ).rejects.toThrow('Total extracted size exceeds limit')
})

it('decodes octal and base-256 numeric fields and rejects malformed pax record lengths', () => {
  expect(readNumber(new Uint8Array([0x80, 1, 1]), 0, 3)).toBe(257)
  expect(readNumber(new TextEncoder().encode('0000010\0'), 0, 8)).toBe(8)
  expect(readNumber(new TextEncoder().encode('invalid\0'), 0, 8)).toBe(0)
  expect(readNumber(new Uint8Array(8), 0, 8)).toBe(0)
  expect(readPaxPath(new TextEncoder().encode('nospace'))).toBeUndefined()
  expect(readPaxPath(new TextEncoder().encode('x path=bad\n'))).toBeUndefined()
  expect(readPaxPath(new TextEncoder().encode('0 path=bad\n'))).toBeUndefined()
  expect(
    readPaxPath(
      new TextEncoder().encode('8 foo=x\n' + paxPath('package/result')),
    ),
  ).toBe('package/result')
})
