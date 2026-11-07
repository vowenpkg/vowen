import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {
  assertSourceSnapshot,
  sourceSnapshot,
} from '../../scripts/quality/source-snapshot.mjs'

test('coverage snapshots reject changed and newly included sources without changing files', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-source-snapshot-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(path.join(root, 'one.mjs'), 'export const value = 1\n')
  const snapshot = sourceSnapshot(root, ['one.mjs'])
  assertSourceSnapshot(root, snapshot, ['one.mjs'])
  writeFileSync(path.join(root, 'two.mjs'), 'export const value = 2\n')
  assert.throws(() =>
    assertSourceSnapshot(root, snapshot, ['one.mjs', 'two.mjs']),
  )
  writeFileSync(path.join(root, 'one.mjs'), 'export const value = 3\n')
  assert.throws(() => assertSourceSnapshot(root, snapshot))
  assert.equal(
    readFileSync(path.join(root, 'one.mjs'), 'utf8'),
    'export const value = 3\n',
  )
})
