import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { apply, plan } from '../../../src/vowen/plan.mts'

async function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-package-paths-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  apply(plan(root, ['utility/paths/packages']))
  const target = path.join(root, '.vowen/scripts/lib/paths/packages.mjs')
  return await import(pathToFileURL(target).href)
}

const files = Object.freeze(
  [
    ['package.json', '.', 'package.json'],
    ['./package.json', '.', 'package.json'],
    ['.\\package.json', '.', 'package.json'],
    ['../package.json', '..', '../package.json'],
    ['..\\package.json', '..', '../package.json'],
    ['lib/package.json', 'lib', 'lib/package.json'],
    ['lib\\package.json', 'lib', 'lib/package.json'],
    ['/package.json', '/', '/package.json'],
    ['/c/package.json', '/c', '/c/package.json'],
    ['/😀/package.json', '/😀', '/😀/package.json'],
    ['C:\\work\\package.json', 'C:/work', 'C:/work/package.json'],
    ['C:\\package.json', 'C:/', 'C:/package.json'],
    ['c:/package.json', 'c:/', 'c:/package.json'],
    ['C:package.json', 'C:', 'C:package.json'],
    ['C:work\\package.json', 'C:work', 'C:work/package.json'],
    ['C:\\..\\package.json', 'C:/', 'C:/package.json'],
    [
      '\\\\server\\share\\package.json',
      '//server/share',
      '//server/share/package.json',
    ],
    [
      '//server/share/package.json',
      '//server/share',
      '//server/share/package.json',
    ],
    [
      '\\\\server\\share\\..\\package.json',
      '//server/share',
      '//server/share/package.json',
    ],
    ['\\\\?\\C:\\package.json', '//?/C:/', '//?/C:/package.json'],
    [
      'work\\mixed/path\\package.json',
      'work/mixed/path',
      'work/mixed/path/package.json',
    ],
    ['///srv//work/package.json', '/srv/work', '/srv/work/package.json'],
  ].map(row => Object.freeze(row)),
)

const directories = Object.freeze(
  [
    ['', '.', 'package.json'],
    ['.', '.', 'package.json'],
    ['..', '..', '../package.json'],
    ['./src/', 'src', 'src/package.json'],
    ['..\\src\\', '../src', '../src/package.json'],
    ['/', '/', '/package.json'],
    ['/c/', '/c', '/c/package.json'],
    ['C:', 'C:', 'C:package.json'],
    ['C:.', 'C:', 'C:package.json'],
    ['C:work', 'C:work', 'C:work/package.json'],
    ['C:\\', 'C:/', 'C:/package.json'],
    ['C:/', 'C:/', 'C:/package.json'],
    ['\\work\\', '/work', '/work/package.json'],
    ['\\\\server\\share\\', '//server/share', '//server/share/package.json'],
    ['//server/share', '//server/share', '//server/share/package.json'],
    ['/foo/./bar/../', '/foo', '/foo/package.json'],
    ['C:\\work\\..\\', 'C:/', 'C:/package.json'],
    ['C:work\\..', 'C:', 'C:package.json'],
    ['../folder/package.json/../', '../folder', '../folder/package.json'],
    ['package.json/', 'package.json', 'package.json/package.json'],
    [
      '/foo/package.json/',
      '/foo/package.json',
      '/foo/package.json/package.json',
    ],
    [
      'C:\\work\\package.json\\',
      'C:/work/package.json',
      'C:/work/package.json/package.json',
    ],
    ['C:package.json\\', 'C:package.json', 'C:package.json/package.json'],
    [
      'C:\\work\\Package.json',
      'C:/work/Package.json',
      'C:/work/Package.json/package.json',
    ],
    [
      '/foo/my-package.json',
      '/foo/my-package.json',
      '/foo/my-package.json/package.json',
    ],
    ['notes.txt', 'notes.txt', 'notes.txt/package.json'],
  ].map(row => Object.freeze(row)),
)

test('emitted package paths recognize exact manifests and preserve drive, UNC and POSIX roots', async t => {
  const mod = await fixture(t)
  for (const [input, dirname, filepath] of files) {
    assert.equal(mod.isPackageJsonFile(input), true, input)
    assert.equal(mod.resolvePackageJsonDirname(input), dirname, input)
    assert.equal(mod.resolvePackageJsonPath(input), filepath, input)
    assert.equal(mod.resolvePackageJsonPath(dirname), filepath, input)
  }
})

test('emitted package paths retain trailing-directory intent and append to non-manifest paths', async t => {
  const mod = await fixture(t)
  for (const [input, dirname, filepath] of directories) {
    assert.equal(mod.isPackageJsonFile(input), false, input)
    assert.equal(mod.resolvePackageJsonDirname(input), dirname, input)
    assert.equal(mod.resolvePackageJsonPath(input), filepath, input)
    assert.equal(mod.resolvePackageJsonDirname(filepath), dirname, input)
  }
})

test('emitted package path operations leave caller inputs unchanged and never resolve relative paths against cwd', async t => {
  const mod = await fixture(t)
  const input = Object.freeze([...files, ...directories].map(row => row[0]))
  const original = [...input]
  const cwd = process.cwd()
  const first = input.map(value => [
    mod.isPackageJsonFile(value),
    mod.resolvePackageJsonDirname(value),
    mod.resolvePackageJsonPath(value),
  ])
  const second = input.map(value => [
    mod.isPackageJsonFile(value),
    mod.resolvePackageJsonDirname(value),
    mod.resolvePackageJsonPath(value),
  ])
  assert.deepEqual(input, original)
  assert.deepEqual(first, second)
  assert.equal(process.cwd(), cwd)
  assert.equal(mod.resolvePackageJsonPath('C:'), 'C:package.json')
  assert.equal(mod.resolvePackageJsonDirname('C:package.json'), 'C:')
  assert.equal(
    mod.resolvePackageJsonPath('../relative'),
    '../relative/package.json',
  )
})
