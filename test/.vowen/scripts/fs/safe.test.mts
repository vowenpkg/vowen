import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  safeDelete,
  safeDeleteSync,
  safeMkdir,
  safeMkdirSync,
} from '../../../../.vowen/scripts/fs/safe.mts'

test('safeMkdir and safeMkdirSync create directories, ignore EEXIST, and rethrow other errors', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-safe-mkdir-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })

  const nestedAsync = path.join(root, 'a', 'b')
  await safeMkdir(nestedAsync)
  assert.equal(existsSync(nestedAsync), true)

  // Non-recursive mkdir on an existing directory triggers EEXIST and is ignored.
  await safeMkdir(nestedAsync, { recursive: false })

  const nestedSync = path.join(root, 'c', 'd')
  safeMkdirSync(nestedSync)
  assert.equal(existsSync(nestedSync), true)
  safeMkdirSync(nestedSync, { recursive: false })

  // Buffer and URL inputs work as PathLike.
  const bufDir = path.join(root, 'buf-dir')
  await safeMkdir(Buffer.from(bufDir))
  assert.equal(existsSync(bufDir), true)

  const urlDir = path.join(root, 'url-dir')
  safeMkdirSync(pathToFileURL(urlDir))
  assert.equal(existsSync(urlDir), true)

  // Non-EEXIST errors are rethrown (ENOENT when recursive: false and parent missing).
  await assert.rejects(
    () =>
      safeMkdir(path.join(root, 'missing-parent', 'child'), {
        recursive: false,
      }),
    { code: 'ENOENT' },
  )
  assert.throws(
    () =>
      safeMkdirSync(path.join(root, 'missing-parent', 'child'), {
        recursive: false,
      }),
    { code: 'ENOENT' },
  )
})

test('safeDelete and safeDeleteSync delete string, Buffer, URL, and array targets safely', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-safe-delete-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })

  const fileOne = path.join(root, 'one.txt')
  const fileTwo = path.join(root, 'two.txt')
  const fileThree = path.join(root, 'three.txt')
  const dirFour = path.join(root, 'four', 'nested')
  writeFileSync(fileOne, '1', 'utf8')
  writeFileSync(fileTwo, '2', 'utf8')
  writeFileSync(fileThree, '3', 'utf8')
  mkdirSync(dirFour, { recursive: true })
  writeFileSync(path.join(dirFour, 'item.txt'), '4', 'utf8')

  await safeDelete(fileOne, {
    allowedDirs: [root],
    maxRetries: 1,
    retryDelay: 10,
  })
  assert.equal(existsSync(fileOne), false)

  await safeDelete([Buffer.from(fileTwo), pathToFileURL(fileThree)], {
    allowedDirs: [root],
  })
  assert.equal(existsSync(fileTwo), false)
  assert.equal(existsSync(fileThree), false)

  // Deleting a missing file succeeds cleanly (ENOENT ignored in nextDeletePath).
  await safeDelete(path.join(root, 'already-missing.txt'), {
    allowedDirs: [root],
  })

  // Sync array + Buffer + URL deletion.
  const syncFile = path.join(root, 'sync.txt')
  writeFileSync(syncFile, 'sync', 'utf8')
  safeDeleteSync(
    [Buffer.from(syncFile), pathToFileURL(path.join(root, 'four'))],
    {
      allowedDirs: [root],
      maxRetries: 1,
      recursive: true,
      retryDelay: 10,
    },
  )
  assert.equal(existsSync(syncFile), false)
  assert.equal(existsSync(path.join(root, 'four')), false)

  // Sync single target using cwd option and relative path.
  const relFile = path.join(root, 'rel.txt')
  writeFileSync(relFile, 'rel', 'utf8')
  safeDeleteSync('rel.txt', { cwd: root })
  assert.equal(existsSync(relFile), false)
})

test('safeDelete accepts an AbortSignal option', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-safe-abort-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })

  const target = path.join(root, 'signal.txt')
  writeFileSync(target, 'remove', 'utf8')
  const controller = new AbortController()

  await safeDelete(target, {
    allowedDirs: [root],
    signal: controller.signal,
  })
  assert.equal(existsSync(target), false)
})

test('safeDelete and safeDeleteSync refuse roots, outside paths, symlinks, and non-ENOENT stat errors', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-safe-guards-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })

  const allowedRoot = path.join(root, 'allowed')
  mkdirSync(allowedRoot)
  const outsideDir = path.join(root, 'outside')
  mkdirSync(outsideDir)
  const outsideFile = path.join(outsideDir, 'keep.txt')
  writeFileSync(outsideFile, 'keep', 'utf8')

  // Refuses deleting an allowed root itself.
  await assert.rejects(
    () => safeDelete(allowedRoot, { allowedDirs: [allowedRoot] }),
    /Refusing to delete an allowed Vowen root/,
  )
  assert.throws(
    () => safeDeleteSync(allowedRoot, { allowedDirs: [allowedRoot] }),
    /Refusing to delete an allowed Vowen root/,
  )

  // Refuses deleting outside cwd / tmpdir / allowedDirs, even with nonexistent roots in allowedDirs.
  const missingRoot = path.join(root, 'does-not-exist-root')
  const nonTmpOutside = path.join(
    path.parse(root).root,
    'vowen-nonexistent-outside-root',
    'target.txt',
  )
  await assert.rejects(
    () =>
      safeDelete(nonTmpOutside, {
        allowedDirs: [missingRoot, allowedRoot],
        cwd: allowedRoot,
      }),
    /Refusing to delete outside an allowed Vowen temporary root/,
  )
  assert.throws(
    () =>
      safeDeleteSync(nonTmpOutside, {
        allowedDirs: [missingRoot, allowedRoot],
        cwd: allowedRoot,
      }),
    /Refusing to delete outside an allowed Vowen temporary root/,
  )

  // Refuses deleting a symlink or traversing through a symlinked directory.
  const realTarget = path.join(allowedRoot, 'real-dir')
  mkdirSync(realTarget)
  writeFileSync(path.join(realTarget, 'inside.txt'), 'data', 'utf8')
  const linkPath = path.join(allowedRoot, 'link-dir')
  symlinkSync(realTarget, linkPath)

  await assert.rejects(
    () => safeDelete(linkPath, { allowedDirs: [allowedRoot] }),
    /Refusing to delete through a symbolic link/,
  )
  await assert.rejects(
    () =>
      safeDelete(path.join(linkPath, 'inside.txt'), {
        allowedDirs: [allowedRoot],
      }),
    /Refusing to delete through a symbolic link/,
  )

  // When an allowedDir itself is a symlink to realTarget, realRelative is used
  // (relative starts with '..') and real children can be deleted safely.
  const symlinkedAllowedRoot = path.join(root, 'symlinked-allowed-root')
  symlinkSync(realTarget, symlinkedAllowedRoot)
  await safeDelete(path.join(realTarget, 'inside.txt'), {
    allowedDirs: [symlinkedAllowedRoot],
    cwd: allowedRoot,
  })
  assert.equal(existsSync(path.join(realTarget, 'inside.txt')), false)

  // Non-ENOENT lstat error (ENOTDIR when intermediate segment is a regular file).
  const blockerFile = path.join(allowedRoot, 'blocker')
  writeFileSync(blockerFile, 'not a dir', 'utf8')
  await assert.rejects(
    () =>
      safeDelete(path.join(blockerFile, 'child.txt'), {
        allowedDirs: [allowedRoot],
      }),
    { code: 'ENOTDIR' },
  )
})
