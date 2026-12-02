import assert from 'node:assert/strict'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  cowCloneDirectorySync,
  cowCloneFileSync,
  cowClonePathSync,
  probeCowSupport,
  resetCowProbeCache,
} from '../../../../.vowen/scripts/fs/cow.mts'

function createTempDir(t: test.TestContext): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'vowen-cow-fs-')))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

test('probeCowSupport probes without writing sourceDir and cleans up probe files', t => {
  resetCowProbeCache()
  const root = createTempDir(t)
  const srcDir = path.join(root, 'src')
  const dstDir = path.join(root, 'dst')
  mkdirSync(srcDir, { recursive: true })
  mkdirSync(dstDir, { recursive: true })

  const probe = probeCowSupport(srcDir, dstDir)
  assert.equal(probe.supported, true)
  if (probe.supported) {
    assert.equal(
      probe.method,
      process.platform === 'darwin'
        ? 'cp-c'
        : process.platform === 'linux'
          ? 'cp-reflink'
          : 'ficlone',
    )
  }
  assert.deepEqual(readdirSync(srcDir), [])
  assert.deepEqual(readdirSync(dstDir), [])

  // Missing path returns probe-error
  const missing = probeCowSupport(path.join(root, 'missing'), dstDir)
  assert.equal(missing.supported, false)
  if (!missing.supported) {
    assert.equal(missing.reason, 'probe-error')
  }
})

test('cowCloneFileSync clones files with independent inodes and preserves symlinks', t => {
  const root = createTempDir(t)
  const srcFile = path.join(root, 'orig.txt')
  const dstFile = path.join(root, 'clone.txt')
  writeFileSync(srcFile, 'hello-cow')

  cowCloneFileSync(srcFile, dstFile)
  assert.equal(readFileSync(dstFile, 'utf8'), 'hello-cow')
  assert.notEqual(lstatSync(srcFile).ino, lstatSync(dstFile).ino)

  // Mutating clone never mutates original
  writeFileSync(dstFile, 'mutated-cow')
  assert.equal(readFileSync(srcFile, 'utf8'), 'hello-cow')

  // Symlink is replicated as symlink
  const srcLink = path.join(root, 'orig.link')
  const dstLink = path.join(root, 'clone.link')
  symlinkSync('orig.txt', srcLink)
  cowCloneFileSync(srcLink, dstLink)
  assert.equal(lstatSync(dstLink).isSymbolicLink(), true)
  assert.equal(readlinkSync(dstLink), 'orig.txt')
})

test('cowCloneDirectorySync and cowClonePathSync clone nested trees and refuse existing destinations', t => {
  resetCowProbeCache()
  const root = createTempDir(t)
  const srcDir = path.join(root, 'tree')
  mkdirSync(path.join(srcDir, 'nested'), { recursive: true })
  writeFileSync(path.join(srcDir, 'nested', 'a.txt'), 'alpha')
  symlinkSync('a.txt', path.join(srcDir, 'nested', 'a.link'))

  const dstDir = path.join(root, 'tree-clone')
  const res = cowCloneDirectorySync(srcDir, dstDir)
  assert.equal(res.ok, true)
  assert.equal(
    readFileSync(path.join(dstDir, 'nested', 'a.txt'), 'utf8'),
    'alpha',
  )
  assert.equal(
    lstatSync(path.join(dstDir, 'nested', 'a.link')).isSymbolicLink(),
    true,
  )

  // Refuses existing destination
  const dup = cowCloneDirectorySync(srcDir, dstDir)
  assert.equal(dup.ok, false)
  if (!dup.ok) {
    assert.equal(dup.reason, 'destination-exists')
  }

  // cowClonePathSync handles single file
  const singleDst = path.join(root, 'single.txt')
  const fileRes = cowClonePathSync(
    path.join(srcDir, 'nested', 'a.txt'),
    singleDst,
  )
  assert.equal(fileRes.ok, true)
  assert.equal(readFileSync(singleDst, 'utf8'), 'alpha')
})
