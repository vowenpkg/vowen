import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkSchemaFileText,
  checkSchemaFiles,
  runCheckSchemaFilesCli,
} from '../../../../packages/check/code-is-law/check-schema-files.mts'

test('checkSchemaFileText catches invalid JSON, plaintext $schema, and empty definitions', () => {
  assert.deepEqual(
    checkSchemaFileText('.config/a.schema.json', '{bad').map(v => v.rule),
    ['schema-invalid-json'],
  )
  assert.deepEqual(
    checkSchemaFileText('.config/a.schema.json', '[]').map(v => v.rule),
    ['schema-invalid-json'],
  )
  assert.deepEqual(
    checkSchemaFileText(
      '.config/ok.schema.json',
      JSON.stringify({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
      }),
    ),
    [],
  )
  assert.deepEqual(
    checkSchemaFileText(
      '.config/bad.schema.json',
      JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#' }),
    ).map(v => v.rule),
    ['schema-plaintext-meta-uri', 'schema-empty-definition'],
  )
})

test('checkSchemaFiles runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-schema-'))
  try {
    assert.equal(runCheckSchemaFilesCli([], root), 0)

    mkdirSync(path.join(root, '.config'), { recursive: true })
    writeFileSync(
      path.join(root, '.config/demo.schema.json'),
      JSON.stringify({ properties: { a: { type: 'string' } } }),
    )
    assert.equal(checkSchemaFiles(root).checkedSchemas, 1)
    assert.equal(runCheckSchemaFilesCli([], root), 0)
    assert.equal(runCheckSchemaFilesCli(['--json'], root), 0)

    writeFileSync(path.join(root, '.config/empty.schema.json'), '{}')
    assert.equal(runCheckSchemaFilesCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-schema-files.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkSchemaFiles().ok, true)
})
