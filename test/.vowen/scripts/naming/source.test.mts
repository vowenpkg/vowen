import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { sourceStem } from '../../../../.vowen/scripts/naming/source.mts'

describe('sourceStem', () => {
  test('strips supported JavaScript and TypeScript source extensions', () => {
    for (const ext of [
      '.js',
      '.ts',
      '.jsx',
      '.tsx',
      '.cjs',
      '.cts',
      '.mjs',
      '.mts',
    ]) {
      assert.equal(sourceStem(`src/dir/module${ext}`), 'module')
    }
    assert.equal(sourceStem('index.ts'), 'index')
    assert.equal(sourceStem('src\\nested\\file.mts'), 'file')
    assert.equal(sourceStem('types/env.d.ts'), 'env.d')
    assert.equal(sourceStem('.ts'), '')
  })

  test('returns undefined when path does not have a source extension', () => {
    for (const nonSource of [
      '',
      'README',
      'package.json',
      'docs/guide.md',
      'src/app.mtsx',
      'src/app.mts.bak',
      'src/dir/',
    ]) {
      assert.equal(sourceStem(nonSource), undefined)
    }
  })
})
