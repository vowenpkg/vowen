import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkTerraformHygiene,
  checkTerraformText,
  runCheckTerraformHygieneCli,
} from '../../../../packages/check/code-is-law/check-terraform-hygiene.mts'

test('checkTerraformText catches public exposure, disabled encryption, hardcoded creds, and 0.0.0.0/0', () => {
  const clean = [
    '# main.tf',
    'resource "aws_db_instance" "db" {',
    '  publicly_accessible = false',
    '  storage_encrypted = true',
    '  password = "${var.db_password}"',
    '  cidr_blocks = ["10.0.0.0/16"]',
    '}',
  ].join('\n')
  assert.deepEqual(checkTerraformText('infra/main.tf', clean), [])

  const bad = [
    'publicly_accessible = true',
    'storage_encrypted = false',
    'secret_key = "literal-secret"',
    'cidr_blocks = ["0.0.0.0/0"]',
  ].join('\n')
  assert.deepEqual(
    checkTerraformText('infra/bad.tf', bad).map(v => v.rule),
    [
      'tf-publicly-accessible',
      'tf-encryption-disabled',
      'tf-hardcoded-credentials',
      'tf-open-world-cidr',
    ],
  )
})

test('checkTerraformHygiene runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-tf-'))
  try {
    assert.equal(runCheckTerraformHygieneCli([], root), 0)

    mkdirSync(path.join(root, 'infra'), { recursive: true })
    writeFileSync(path.join(root, 'infra/main.tf'), 'encrypted = true\n')
    assert.equal(checkTerraformHygiene(root).checkedFiles, 1)
    assert.equal(runCheckTerraformHygieneCli([], root), 0)
    assert.equal(runCheckTerraformHygieneCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'infra/bad.tf'), 'encrypted = false\n')
    assert.equal(runCheckTerraformHygieneCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-terraform-hygiene.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkTerraformHygiene().ok, true)
})
