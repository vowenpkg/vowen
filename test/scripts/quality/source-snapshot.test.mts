import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  assertSourceSnapshot,
  sourceSnapshot,
  utilitySources,
} from '../../../scripts/quality/source-snapshot.mts'

test('inventories utility sources and rejects changed snapshots', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'vowen-source-snapshot-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const directory = path.join(root, 'packages/pasta/src')
  mkdirSync(path.join(directory, 'nested'), { recursive: true })
  writeFileSync(path.join(directory, 'nested/helper.cjs'), 'module.exports = 1')
  writeFileSync(path.join(directory, 'tool.mjs'), 'export default 2')
  writeFileSync(path.join(directory, 'README.md'), 'ignored')

  const files = utilitySources(root)
  assert.deepEqual(files, [
    'packages/pasta/src/nested/helper.cjs',
    'packages/pasta/src/tool.mjs',
  ])
  const expected = sourceSnapshot(root, files.toReversed())
  assert.deepEqual(Object.keys(expected), files)
  assertSourceSnapshot(root, expected)
  assert.throws(
    () => assertSourceSnapshot(root, expected, files.slice(1)),
    /stale/,
  )

  writeFileSync(path.join(directory, 'tool.mjs'), 'export default 3')
  assert.throws(() => assertSourceSnapshot(root, expected), /stale/)
})
