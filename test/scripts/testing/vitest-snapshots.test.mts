import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import {
  resolveVitestSnapshotPath,
  vitestConfigSource,
} from '../../../scripts/testing/vitest-snapshots.mts'

test('Vitest snapshots use flat files in the shared Vowen snapshot tree', () => {
  const root = path.join(path.sep, 'repo')
  assert.equal(
    resolveVitestSnapshotPath(
      path.join(root, 'test'),
      path.join(root, 'test/snapshots/vite'),
      path.join(root, 'test/pasta/unit/setup.test.mts'),
      '.snap',
    ),
    path.join(root, 'test/snapshots/vite/pasta__unit__setup.test.mts.snap'),
  )
})

test('Vitest snapshot paths reject tests outside the test tree', () => {
  assert.throws(
    () =>
      resolveVitestSnapshotPath(
        path.join(path.sep, 'repo/test'),
        path.join(path.sep, 'repo/test/snapshots/vite'),
        path.join(path.sep, 'repo/catalog/outside.test.mts'),
        '.snap',
      ),
    /outside its test root/u,
  )
})

test('generated Vitest config routes snapshots to the repository snapshot root', () => {
  const source = vitestConfigSource(
    { test: { include: ['test/**/*.test.mts'] } },
    '/repo',
    '/tmp/execution',
  )
  assert.match(source, /test[/\\]snapshots[/\\]vite/u)
  assert.match(source, /resolveSnapshotPath/u)
})
