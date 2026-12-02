import test from 'node:test'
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
import {
  safeDelete,
  safeDeleteSync,
  safeMkdir,
  safeMkdirSync,
} from '../../../.vowen/scripts/fs/safe.mts'

function managedRoot(t: test.TestContext): string {
  const parent = path.join(os.homedir(), '.vowen')
  mkdirSync(parent, { recursive: true })
  const root = mkdtempSync(path.join(parent, 'runtime-fs-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('safe deletion accepts only explicit narrow managed roots outside cwd and tmp', async t => {
  const root = managedRoot(t)
  const file = path.join(root, 'owned')
  writeFileSync(file, 'data')

  assert.throws(() => safeDeleteSync(file))
  assert.throws(() => safeDeleteSync(root, { allowedDirs: [root] }))
  safeDeleteSync(file, { allowedDirs: [root] })
  assert.equal(existsSync(file), false)

  const asyncFile = path.join(root, 'async-owned')
  writeFileSync(asyncFile, 'data')
  await assert.rejects(safeDelete(asyncFile))
  await assert.rejects(safeDelete(root, { allowedDirs: [root] }))
  await safeDelete(asyncFile, { allowedDirs: [root] })
  assert.equal(existsSync(asyncFile), false)
})

test('safe deletion refuses symlink traversal and treats missing targets as success', async t => {
  const root = managedRoot(t)
  const elsewhere = mkdtempSync(path.join(os.tmpdir(), 'runtime-fs-outside-'))
  t.after(() => rmSync(elsewhere, { recursive: true, force: true }))
  const protectedFile = path.join(elsewhere, 'keep')
  writeFileSync(protectedFile, 'keep')
  symlinkSync(elsewhere, path.join(root, 'link'))

  assert.throws(() =>
    safeDeleteSync(path.join(root, 'link', 'keep'), { allowedDirs: [root] }),
  )
  await assert.rejects(
    safeDelete(path.join(root, 'link', 'keep'), { allowedDirs: [root] }),
  )
  assert.equal(existsSync(protectedFile), true)
  safeDeleteSync(path.join(root, 'missing'), { allowedDirs: [root] })
  await safeDelete(path.join(root, 'also-missing'), { allowedDirs: [root] })
})

test('safe mkdir creates nested directories recursively and tolerates existing paths', async t => {
  const root = managedRoot(t)
  const syncPath = path.join(root, 'sync', 'nested')
  safeMkdirSync(syncPath)
  safeMkdirSync(syncPath)
  assert.equal(existsSync(syncPath), true)

  const asyncPath = path.join(root, 'async', 'nested')
  await safeMkdir(asyncPath)
  await safeMkdir(asyncPath)
  assert.equal(existsSync(asyncPath), true)
})
