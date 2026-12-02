import assert from 'node:assert/strict'
import test from 'node:test'

import { isCoveredByFiles } from '../../../../.vowen/scripts/pack/files.mts'

test('isCoveredByFiles covers everything when files field is missing or empty', () => {
  assert.equal(isCoveredByFiles('dist/index.js', undefined), true)
  assert.equal(isCoveredByFiles('README.md', []), true)
})

test('isCoveredByFiles matches exact files and directory prefixes with normalization', () => {
  const files = ['dist/', './bin/cli.mjs', 'README.md']
  assert.equal(isCoveredByFiles('dist/index.js', files), true)
  assert.equal(isCoveredByFiles('./dist\\nested\\file.js', files), true)
  assert.equal(isCoveredByFiles('dist', files), true)
  assert.equal(isCoveredByFiles('dist2/index.js', files), false)
  assert.equal(isCoveredByFiles('bin/cli.mjs', files), true)
  assert.equal(isCoveredByFiles('README.md', files), true)
  assert.equal(isCoveredByFiles('src/index.ts', files), false)
})

test('isCoveredByFiles matches simple one-level globs', () => {
  assert.equal(isCoveredByFiles('lib/foo.js', ['lib/*.js']), true)
  assert.equal(isCoveredByFiles('lib/foo.ts', ['lib/*.js']), false)
  assert.equal(isCoveredByFiles('other/foo.js', ['lib/*.js']), false)
  assert.equal(isCoveredByFiles('index.d.ts', ['*.d.ts']), true)
  assert.equal(isCoveredByFiles('lib/anything', ['lib/*']), true)
  assert.equal(isCoveredByFiles('anything', ['*']), true)
})
