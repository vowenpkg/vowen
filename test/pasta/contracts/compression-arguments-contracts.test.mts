import { expect, it } from 'vitest'
import {
  resolveFileArgs,
  stripExt,
} from '../../../packages/pasta/src/compression/shared.mts'

it('keeps explicit compression destinations and caller options by identity', () => {
  const options = { level: 4 }
  const result = resolveFileArgs(
    'compress',
    'source.txt',
    'output.gz',
    options,
    () => 'unused',
  )
  expect({ ...result }).toEqual({
    destPath: 'output.gz',
    options,
    inPlace: false,
  })
  expect(result.options).toBe(options)
  expect(Object.isFrozen(result)).toBe(true)
})

it('computes the requested in-place destination and rejects absent or identical destinations', () => {
  const options = { inPlace: true }
  const result = resolveFileArgs(
    'compress',
    'source.txt',
    options,
    undefined,
    source => source + '.gz',
  )
  expect({ ...result }).toEqual({
    destPath: 'source.txt.gz',
    options,
    inPlace: true,
  })
  expect(() =>
    resolveFileArgs(
      'compress',
      'source.txt',
      'source.txt',
      undefined,
      () => '',
    ),
  ).toThrow('srcPath and destPath must differ')
  expect(() =>
    resolveFileArgs('compress', 'source.txt', undefined, undefined, () => ''),
  ).toThrow('missing destPath')
  expect(() =>
    resolveFileArgs(
      'compress',
      'source.txt',
      { inPlace: false },
      undefined,
      () => '',
    ),
  ).toThrow('missing destPath')
})

it('strips only accepted trailing extensions without changing the rest of the path', () => {
  const extensions = new Set(['.gz', '.gzip'])
  expect(stripExt('/Temp/MyFile.TXT.GZ', extensions)).toBe('/Temp/MyFile.TXT')
  expect(stripExt('/Temp/MyFile.gz.txt', extensions)).toBe(
    '/Temp/MyFile.gz.txt',
  )
  expect(stripExt('/Temp/MyFile', extensions)).toBe('/Temp/MyFile')
})
