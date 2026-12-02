import assert from 'node:assert/strict'
import test from 'node:test'

import {
  hasSourceExtension,
  SCRIPT_SOURCE_EXTENSIONS,
  SOURCE_EXTENSIONS,
} from '../../../../.vowen/scripts/constants/source-extensions.mts'

test('SOURCE_EXTENSIONS and SCRIPT_SOURCE_EXTENSIONS list canonical JS/TS suffixes', () => {
  assert.deepEqual(SOURCE_EXTENSIONS, ['.mts', '.ts', '.mjs', '.js'])
  assert.deepEqual(SCRIPT_SOURCE_EXTENSIONS, [
    '.mts',
    '.ts',
    '.mjs',
    '.js',
    '.cjs',
    '.cts',
  ])
})

test('hasSourceExtension matches only SOURCE_EXTENSIONS suffixes', () => {
  for (const ext of SOURCE_EXTENSIONS) {
    assert.equal(hasSourceExtension(`src/index${ext}`), true)
  }

  assert.equal(hasSourceExtension('src/index.cjs'), false)
  assert.equal(hasSourceExtension('src/index.cts'), false)
  assert.equal(hasSourceExtension('package.json'), false)
  assert.equal(hasSourceExtension('mts'), false)
  assert.equal(hasSourceExtension(''), false)
})
