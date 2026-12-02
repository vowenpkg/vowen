import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import {
  readFileBinary,
  readFileBinarySync,
  readFileUtf8,
  readFileUtf8Sync,
  safeReadFile,
  safeReadFileSync,
} from '../../../packages/pasta/src/fs/read-file.mts'

it('returns matching string and buffer fallbacks for real absent caller files', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'vowen-reader-'))
  try {
    const missing = path.join(directory, 'absent')
    const fallback = Buffer.from([0, 255])
    for (const read of [safeReadFile, safeReadFileSync]) {
      expect(await read(missing)).toBeUndefined()
      expect(
        await read(missing, { encoding: null, defaultValue: fallback }),
      ).toBe(fallback)
      expect(
        await read(missing, { encoding: null, defaultValue: 'wrong type' }),
      ).toBeUndefined()
      expect(await read(missing, { defaultValue: 42 })).toBe('42')
      expect(
        await read(missing, {
          defaultValue: { toString: () => 'caller fallback' },
        }),
      ).toBe('caller fallback')
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('honors encoding overloads, forces binary/UTF8 helpers and leaves frozen caller options intact', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'vowen-reader-'))
  try {
    const filename = path.join(directory, 'payload')
    writeFileSync(filename, 'hello')
    for (const read of [readFileBinary, readFileBinarySync]) {
      expect(await read(filename, 'utf8')).toEqual(Buffer.from('hello'))
      expect(await read(filename, Object.freeze({ encoding: 'utf8' }))).toEqual(
        Buffer.from('hello'),
      )
    }
    for (const read of [readFileUtf8, readFileUtf8Sync]) {
      expect(await read(filename, 'hex')).toBe('hello')
      expect(await read(filename, Object.freeze({ encoding: 'hex' }))).toBe(
        'hello',
      )
    }
    for (const read of [safeReadFile, safeReadFileSync]) {
      expect(await read(filename, 'hex')).toBe('68656c6c6f')
      expect(await read(filename, Object.freeze({ encoding: null }))).toEqual(
        Buffer.from('hello'),
      )
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
