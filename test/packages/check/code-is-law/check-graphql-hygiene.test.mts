import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkGraphqlHygiene,
  checkGraphqlText,
  runCheckGraphqlHygieneCli,
} from '../../../../packages/check/code-is-law/check-graphql-hygiene.mts'

test('checkGraphqlText catches bare @deprecated, sensitive fields, empty types, and duplicate root types', () => {
  const clean = [
    '# Schema comment',
    'type Query {',
    '  legacy: String @deprecated(reason: "Use v2")',
    '}',
  ].join('\n')
  assert.deepEqual(checkGraphqlText('schema.graphql', clean), [])

  const bad = [
    'type Query {',
    '  oldField: String @deprecated',
    '}',
    'type Query {',
    '  other: String',
    '}',
    'type User {',
    '  passwordHash: String!',
    '}',
    'type Empty {}',
  ].join('\n')
  assert.deepEqual(
    checkGraphqlText('schema.gql', bad).map(v => v.rule),
    [
      'graphql-deprecated-missing-reason',
      'graphql-duplicate-root-type',
      'graphql-sensitive-field-exposed',
      'graphql-empty-type',
    ],
  )
})

test('checkGraphqlHygiene scans GraphQL files and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-gql-'))
  try {
    assert.equal(checkGraphqlHygiene(root).checkedFiles, 0)
    mkdirSync(path.join(root, 'api'), { recursive: true })
    writeFileSync(
      path.join(root, 'api/schema.graphql'),
      'type Query {\n  ok: Boolean\n}\n',
    )
    assert.equal(runCheckGraphqlHygieneCli([], root), 0)
    assert.equal(runCheckGraphqlHygieneCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'api/bad.gql'), 'type Empty {}\n')
    assert.equal(runCheckGraphqlHygieneCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkGraphqlHygiene().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-graphql-hygiene.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
