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
  canUseNodeFsGlob,
  glob,
  globSync,
} from '../../../../.vowen/scripts/globs/match.mts'

function createFixtureDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-globs-match-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('canUseNodeFsGlob allows undefined, empty, cwd, and ignore options only', () => {
  assert.equal(canUseNodeFsGlob(), true)
  assert.equal(canUseNodeFsGlob(undefined), true)
  assert.equal(canUseNodeFsGlob({}), true)
  assert.equal(canUseNodeFsGlob({ cwd: '/tmp' }), true)
  assert.equal(canUseNodeFsGlob({ ignore: ['**/dist'] }), true)
  assert.equal(canUseNodeFsGlob({ cwd: '/tmp', ignore: ['**/dist'] }), true)

  assert.equal(canUseNodeFsGlob({ dot: true }), false)
  assert.equal(canUseNodeFsGlob({ cwd: '/tmp', onlyFiles: false }), false)
  assert.equal(canUseNodeFsGlob({ ignore: ['a'], absolute: true }), false)
})

test('glob and globSync match files on the native node:fs path, skip directories, ignore dangling symlinks, and normalize ignore/results', async t => {
  const dir = createFixtureDir(t)
  mkdirSync(path.join(dir, 'src'), { recursive: true })
  mkdirSync(path.join(dir, 'ignored'), { recursive: true })
  mkdirSync(path.join(dir, 'sub.txt'), { recursive: true })
  writeFileSync(path.join(dir, 'root.txt'), 'root', 'utf8')
  writeFileSync(path.join(dir, 'src', 'a.txt'), 'a', 'utf8')
  writeFileSync(path.join(dir, 'src', 'b.md'), 'b', 'utf8')
  writeFileSync(path.join(dir, 'ignored', 'skip.txt'), 'skip', 'utf8')
  writeFileSync(path.join(dir, 'slash\\name.txt'), 'slash', 'utf8')
  symlinkSync(
    path.join(dir, 'does-not-exist.txt'),
    path.join(dir, 'dangling.txt'),
  )

  const asyncRes = await glob(['**/*.txt'], {
    cwd: dir,
    ignore: ['ignored/', '/', '*.md'],
  })
  assert.deepEqual(asyncRes.toSorted(), [
    'root.txt',
    'slash/name.txt',
    'src/a.txt',
  ])

  const syncRes = globSync('**/*.txt', {
    cwd: dir,
    ignore: ['ignored/', '/', '*.md'],
  })
  assert.deepEqual(syncRes.toSorted(), [
    'root.txt',
    'slash/name.txt',
    'src/a.txt',
  ])
})

test('glob and globSync default cwd to "." when options are omitted', async t => {
  const dir = createFixtureDir(t)
  writeFileSync(path.join(dir, 'local.txt'), 'local', 'utf8')
  mkdirSync(path.join(dir, 'dir.txt'), { recursive: true })

  const origCwd = process.cwd()
  process.chdir(dir)
  t.after(() => process.chdir(origCwd))

  assert.deepEqual(await glob('*.txt'), ['local.txt'])
  assert.deepEqual(globSync('*.txt'), ['local.txt'])
})

test('glob and globSync delegate to fast-glob when non-native options are supplied', async t => {
  const dir = createFixtureDir(t)
  mkdirSync(path.join(dir, 'ignored'), { recursive: true })
  writeFileSync(path.join(dir, '.hidden.txt'), 'hidden', 'utf8')
  writeFileSync(path.join(dir, 'visible.txt'), 'visible', 'utf8')
  writeFileSync(path.join(dir, 'ignored', '.skip.txt'), 'skip', 'utf8')

  const asyncWithoutIgnore = await glob('*.txt', { cwd: dir, dot: true })
  assert.deepEqual(asyncWithoutIgnore.toSorted(), [
    '.hidden.txt',
    'visible.txt',
  ])

  const asyncWithIgnore = await glob('**/*.txt', {
    cwd: dir,
    dot: true,
    ignore: ['ignored/'],
  })
  assert.deepEqual(asyncWithIgnore.toSorted(), ['.hidden.txt', 'visible.txt'])

  const syncWithoutIgnore = globSync('*.txt', { cwd: dir, dot: true })
  assert.deepEqual(syncWithoutIgnore.toSorted(), ['.hidden.txt', 'visible.txt'])

  const syncWithIgnore = globSync('**/*.txt', {
    cwd: dir,
    dot: true,
    ignore: ['ignored/'],
  })
  assert.deepEqual(syncWithIgnore.toSorted(), ['.hidden.txt', 'visible.txt'])
})
