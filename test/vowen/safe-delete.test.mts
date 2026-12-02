import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  symlinkSync,
  rmSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  safeDelete,
  safeDeleteSync,
} from '../../packages/pasta/src/safe-delete.mts'
import { strictDelete } from '../../.vowen/scripts/fs/strict.mts'
function dir(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-delete-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}
test('safe deletion requires a boundary and rejects roots, traversal and symlink escapes', async t => {
  const root = dir(t),
    outside = dir(t)
  writeFileSync(path.join(outside, 'keep'), 'keep')
  symlinkSync(outside, path.join(root, 'escape'))
  for (const file of [
    '',
    '.',
    '..',
    '../keep',
    '/tmp',
    'C:\\Windows',
    'C:relative',
    'a/../b',
    '.git/config',
    'escape/keep',
  ]) {
    assert.throws(() => safeDeleteSync(file, { root }))
    await assert.rejects(safeDelete(file, { root }))
  }
  assert.throws(() => safeDeleteSync('file'))
  assert.ok(existsSync(path.join(outside, 'keep')))
})
test('safe deletion removes owned files, allows missing files and requires explicit recursive cleanup', async t => {
  const root = dir(t)
  safeDeleteSync('missing', { root })
  writeFileSync(path.join(root, 'file'), 'data')
  await safeDelete('file', { root })
  assert.ok(!existsSync(path.join(root, 'file')))
  mkdirSync(path.join(root, 'build'))
  writeFileSync(path.join(root, 'build/artifact'), 'data')
  assert.throws(() => safeDeleteSync('build', { root }))
  safeDeleteSync('build', { root, recursive: true })
  assert.ok(!existsSync(path.join(root, 'build')))
})

test('strict deletion removes a temporary directory through the promise API', async t => {
  const root = dir(t)
  writeFileSync(path.join(root, 'file'), 'data')
  await strictDelete(root, { base: os.tmpdir() })
  assert.ok(!existsSync(root))
})
