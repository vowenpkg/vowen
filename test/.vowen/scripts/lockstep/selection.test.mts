import assert from 'node:assert/strict'
import test from 'node:test'

import type { Row } from '../../../../.vowen/scripts/lockstep/schema.mts'
import {
  parseLockstepSelection,
  selectLockstepRows,
} from '../../../../.vowen/scripts/lockstep/selection.mts'

test('parseLockstepSelection parses default, --id, mode, and --offline flags', () => {
  assert.deepEqual(parseLockstepSelection([]), {
    id: undefined,
    mode: 'check',
    offline: false,
  })

  assert.deepEqual(parseLockstepSelection(['--id', 'row-1', '--plan']), {
    id: 'row-1',
    mode: 'plan',
    offline: false,
  })

  assert.deepEqual(
    parseLockstepSelection(['--id=upstream-a', '--verify', '--offline']),
    {
      id: 'upstream-a',
      mode: 'verify',
      offline: true,
    },
  )

  assert.deepEqual(parseLockstepSelection(['--json', '--offline']), {
    id: undefined,
    mode: 'check',
    offline: true,
  })
})

test('parseLockstepSelection rejects invalid --id and conflicting modes', () => {
  assert.throws(
    () => parseLockstepSelection(['--id']),
    /Invalid lockstep selection/,
  )
  assert.throws(
    () => parseLockstepSelection(['--id=']),
    /Invalid lockstep selection/,
  )
  assert.throws(
    () => parseLockstepSelection(['--id', '--offline']),
    /Invalid lockstep selection/,
  )
  assert.throws(
    () => parseLockstepSelection(['--id', 'a', '--id=b']),
    /Invalid lockstep selection/,
  )

  assert.throws(
    () => parseLockstepSelection(['--plan', '--verify']),
    /Conflicting lockstep modes/,
  )
  assert.throws(
    () => parseLockstepSelection(['--verify', '--plan']),
    /Conflicting lockstep modes/,
  )
  assert.throws(
    () => parseLockstepSelection(['--plan', '--plan']),
    /Conflicting lockstep modes/,
  )
})

test('selectLockstepRows returns copy when id is undefined, prefers exact id, falls back to upstream, and throws on unknown', () => {
  const rows: Array<{ area: string; row: Row }> = [
    {
      area: 'core',
      row: {
        id: 'pin-acorn',
        kind: 'version-pin',
        upgrade_policy: 'track-latest',
        upstream: 'acorn',
      },
    },
    {
      area: 'core',
      row: {
        id: 'acorn',
        kind: 'version-pin',
        upgrade_policy: 'locked',
        upstream: 'other',
      },
    },
    {
      area: 'spec',
      row: {
        id: 'spec-1',
        kind: 'spec-conformance',
        local_impl: 'src/spec.mts',
        spec_version: 'v1',
        upstream: 'ecma',
      },
    },
    {
      area: 'lang',
      row: {
        category: 'parser',
        description: 'Lang parity row without upstream',
        id: 'lang-1',
        kind: 'lang-parity',
        name: 'Lang 1',
        ports: { ts: { status: 'implemented' } },
      },
    },
  ]

  const all = selectLockstepRows(rows, undefined)
  assert.deepEqual(all, rows)
  assert.notEqual(all, rows)

  // Exact id match wins over upstream match ('acorn' matches row.id === 'acorn').
  assert.deepEqual(selectLockstepRows(rows, 'acorn'), [rows[1]])

  // Falls back to upstream match when no exact row.id matches.
  assert.deepEqual(selectLockstepRows(rows, 'ecma'), [rows[2]])

  assert.throws(
    () => selectLockstepRows(rows, 'missing-id'),
    /Unknown lockstep selection\. Where: --id missing-id/,
  )
})
