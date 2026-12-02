import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  editablePath,
  physicalPath,
  relativePath,
  within,
} from '../../../../../.vowen/scripts/lockstep/assist/paths.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lockstep-paths-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('relativePath accepts plain relative POSIX paths and rejects unsafe values', () => {
  assert.equal(relativePath('src/index.mts'), 'src/index.mts')
  assert.equal(relativePath('file'), 'file')

  const invalid = [
    '',
    'a\\b',
    'a%20b',
    'a\0b',
    'a b',
    'a\x7fb',
    'C:foo',
    '/leading',
    'trailing/',
    'a//b',
    '.',
    '..',
    'a/./b',
    'a/../b',
  ]
  for (const value of invalid) {
    assert.throws(
      () => relativePath(value),
      /Expected a plain relative POSIX path/,
    )
  }
})

test('within matches exact paths and directory prefixes only', () => {
  assert.equal(within('src/a', ['src/a']), true)
  assert.equal(within('src/a/file.mts', ['src/a']), true)
  assert.equal(within('src/ab', ['src/a']), false)
  assert.equal(within('other/file.mts', ['src/a']), false)
  assert.equal(within('src/a', []), false)
  assert.throws(() => within('src/../a', ['src']), /Expected a plain/)
  assert.throws(() => within('src/a', ['../src']), /Expected a plain/)
})

test('physicalPath resolves existing and missing paths while rejecting symlinks and non-ENOENT errors', t => {
  const dir = makeTempDir(t)
  mkdirSync(path.join(dir, 'src'), { recursive: true })
  writeFileSync(path.join(dir, 'src', 'file.txt'), 'ok', 'utf8')

  assert.equal(
    physicalPath(dir, 'src/file.txt'),
    path.join(dir, 'src', 'file.txt'),
  )
  assert.equal(
    physicalPath(dir, 'src/missing/child.txt'),
    path.join(dir, 'src', 'missing', 'child.txt'),
  )

  symlinkSync(path.join(dir, 'src', 'file.txt'), path.join(dir, 'link.txt'))
  assert.throws(
    () => physicalPath(dir, 'link.txt'),
    /Symlinks are not accepted: link\.txt/,
  )

  symlinkSync(path.join(dir, 'src'), path.join(dir, 'link-dir'))
  assert.throws(
    () => physicalPath(dir, 'link-dir/file.txt'),
    /Symlinks are not accepted: link-dir\/file\.txt/,
  )

  assert.throws(
    () => physicalPath(dir, 'src/file.txt/nested'),
    (error: unknown) =>
      error instanceof Error &&
      (error as NodeJS.ErrnoException).code === 'ENOTDIR',
  )
})

test('editablePath allows declared editable files and rejects out-of-scope or protected paths', () => {
  const scope = {
    localAreas: ['src/impl', 'upstream', 'node_modules', 'dist'],
    testAreas: ['test/impl'],
  }

  assert.doesNotThrow(() => editablePath('src/impl/main.mts', scope))
  assert.doesNotThrow(() => editablePath('test/impl/main.test.mts', scope))

  assert.throws(
    () => editablePath('other/main.mts', scope),
    /Patch is outside the declared local and test areas/,
  )

  const protectedPaths = [
    'src/impl/.hidden.mts',
    'src/impl/allowlist.json',
    'src/impl/expected-fail.json',
    'src/impl/generated/out.mts',
    'src/impl/LockstepHelper.mts',
    'test/impl/MySnapshot.txt',
    'upstream/pkg/index.js',
    'node_modules/pkg/index.js',
    'dist/index.js',
  ]
  for (const target of protectedPaths) {
    assert.throws(
      () => editablePath(target, scope),
      /Protected path cannot be changed/,
    )
  }
})
