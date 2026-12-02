import assert from 'node:assert/strict'
import {
  mkdtempSync,
  mkdirSync,
  existsSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { envAsBoolean } from '../../../.vowen/scripts/env/boolean.mts'
import { safeDelete, safeDeleteSync } from '../../../.vowen/scripts/fs/safe.mts'

test('environment booleans preserve trimming and explicit defaults', () => {
  assert.equal(envAsBoolean(' true '), true)
  assert.equal(envAsBoolean(' YES '), true)
  assert.equal(envAsBoolean(' true ', { trim: false }), false)
  assert.equal(envAsBoolean(undefined, { defaultValue: true }), true)
  assert.equal(envAsBoolean('  ', { defaultValue: true }), true)
  assert.equal(envAsBoolean('false', { defaultValue: true }), false)
})

test('environment booleans accept settings values without string coercion', () => {
  assert.equal(envAsBoolean(true), true)
  assert.equal(envAsBoolean(false), false)
  assert.equal(envAsBoolean(1), true)
  assert.equal(envAsBoolean(0), false)
  assert.equal(envAsBoolean(null), false)
  assert.equal(envAsBoolean(null, { defaultValue: true }), true)
})

test('filesystem deletion removes scoped children and tolerates missing targets', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-fs-safe-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const asyncTarget = path.join(root, 'async')
  const syncTarget = path.join(root, 'sync')
  mkdirSync(asyncTarget)
  mkdirSync(syncTarget)
  await safeDelete(asyncTarget)
  safeDeleteSync(syncTarget)
  await safeDelete(asyncTarget)
  safeDeleteSync(syncTarget)
  assert.equal(existsSync(asyncTarget), false)
  assert.equal(existsSync(syncTarget), false)
})

test('filesystem deletion rejects symlink traversal without deleting its target', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-fs-safe-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const target = path.join(root, 'target')
  const link = path.join(root, 'link')
  mkdirSync(path.join(target, 'child'), { recursive: true })
  symlinkSync(target, link, 'junction')
  await assert.rejects(safeDelete(path.join(link, 'child')), /symbolic link/)
  assert.throws(() => safeDeleteSync(path.join(link, 'child')), /symbolic link/)
  assert.equal(existsSync(path.join(target, 'child')), true)
})
