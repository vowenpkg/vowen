import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkProtobufHygiene,
  checkProtobufText,
  runCheckProtobufHygieneCli,
} from '../../../../packages/check/code-is-law/check-protobuf-hygiene.mts'

test('checkProtobufText enforces proto3/edition, package, PascalCase types, and valid unique field tags', () => {
  const clean = [
    'syntax = "proto3";',
    'package acme.v1;',
    '// comment',
    'enum Status {',
    '  STATUS_UNSPECIFIED = 0;',
    '}',
    'message User {',
    '  string id = 1;',
    '  string email = 2;',
    '}',
  ].join('\n')
  assert.deepEqual(checkProtobufText('proto/user.proto', clean), [])

  const bad = [
    'syntax = "proto2";',
    'message bad_user {',
    '  string a = 0;',
    '  string b = 1;',
    '  string c = 1;',
    '}',
  ].join('\n')
  assert.deepEqual(
    checkProtobufText('proto/bad.proto', bad).map(v => v.rule),
    [
      'proto-missing-or-legacy-syntax',
      'proto-missing-package',
      'proto-non-pascal-type-name',
      'proto-invalid-field-number',
      'proto-duplicate-field-number',
    ],
  )
})

test('checkProtobufHygiene scans .proto files and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-proto-'))
  try {
    assert.equal(checkProtobufHygiene(root).checkedFiles, 0)
    mkdirSync(path.join(root, 'proto'), { recursive: true })
    writeFileSync(
      path.join(root, 'proto/ok.proto'),
      'edition = "2023";\npackage ok.v1;\nmessage Ping {\n  string id = 1;\n}\n',
    )
    assert.equal(runCheckProtobufHygieneCli([], root), 0)
    assert.equal(runCheckProtobufHygieneCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'proto/bad.proto'), 'message nope {}\n')
    assert.equal(runCheckProtobufHygieneCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkProtobufHygiene().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-protobuf-hygiene.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
