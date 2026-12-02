import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SNAPSHOT_HOSTILE_BUILTINS,
  findSnapshotHostileRequires,
} from '../../../../.vowen/scripts/hooks/snapshot-hostile-builtins.mts'

test('SNAPSHOT_HOSTILE_BUILTINS includes node:sqlite', () => {
  assert.ok(SNAPSHOT_HOSTILE_BUILTINS.includes('node:sqlite'))
})

test('findSnapshotHostileRequires finds single-quoted, double-quoted, and padded require calls', () => {
  assert.deepEqual(
    findSnapshotHostileRequires("const db = require('node:sqlite')"),
    ['node:sqlite'],
  )
  assert.deepEqual(
    findSnapshotHostileRequires('const db = require("node:sqlite")'),
    ['node:sqlite'],
  )
  assert.deepEqual(
    findSnapshotHostileRequires("const db = require( \n 'node:sqlite'\t )"),
    ['node:sqlite'],
  )
})

test('findSnapshotHostileRequires returns empty array when no hostile require is present', () => {
  assert.deepEqual(findSnapshotHostileRequires(''), [])
  assert.deepEqual(
    findSnapshotHostileRequires("const fs = require('node:fs')"),
    [],
  )
  assert.deepEqual(
    findSnapshotHostileRequires(
      "const db = process.getBuiltinModule('node:sqlite')",
    ),
    [],
  )
})
