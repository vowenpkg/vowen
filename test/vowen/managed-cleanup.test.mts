import assert from 'node:assert/strict'
import test from 'node:test'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { safeDelete, safeDeleteSync } from '../../.vowen/scripts/fs/safe.mts'

function managedDirectory(t: test.TestContext): string {
  const directory = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-managed-cleanup-')),
  )
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

test('managed cleanup removes a child but preserves its owned root', async t => {
  const root = managedDirectory(t)
  const target = path.join(root, 'staging')
  mkdirSync(target)
  writeFileSync(path.join(target, 'artifact'), 'managed')

  await safeDelete(target, { allowedDirs: [root] })

  assert.equal(lstatSync(root).isDirectory(), true)
  assert.throws(() => safeDeleteSync(root, { allowedDirs: [root] }))
})

test('managed cleanup refuses to traverse a symlink under an allowed root', t => {
  const root = managedDirectory(t)
  const outside = managedDirectory(t)
  writeFileSync(path.join(outside, 'keep'), 'outside')
  symlinkSync(outside, path.join(root, 'linked'), 'dir')

  assert.throws(() =>
    safeDeleteSync(path.join(root, 'linked', 'keep'), {
      allowedDirs: [root],
    }),
  )
  assert.equal(lstatSync(path.join(outside, 'keep')).isFile(), true)
})
