import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkPulumiConfig,
  checkPulumiText,
  runCheckPulumiConfigCli,
} from '../../../../packages/check/code-is-law/check-pulumi-config.mts'

test('checkPulumiText validates project name/runtime, encrypted stack secrets, and HTTPS URLs', () => {
  assert.deepEqual(
    checkPulumiText(
      'Pulumi.yaml',
      '# project\nname: demo\nruntime: nodejs\n',
    ),
    [],
  )
  assert.deepEqual(
    checkPulumiText('Pulumi.yaml', 'description: missing\n').map(v => v.rule),
    ['pulumi-missing-project-field', 'pulumi-missing-project-field'],
  )
  assert.deepEqual(
    checkPulumiText(
      'Pulumi.prod.yaml',
      'config:\n  app:dbPassword:\n    secure: AAABBB\n  app:url: https://api.example.com\n',
    ),
    [],
  )
  assert.deepEqual(
    checkPulumiText(
      'Pulumi.prod.yaml',
      'config:\n  app:dbPassword: plainsecret\n  app:endpoint: http://api.example.com\n',
    ).map(v => v.rule),
    ['pulumi-plaintext-secret', 'pulumi-plaintext-http'],
  )
})

test('checkPulumiConfig scans Pulumi YAML files and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-pulumi-'))
  try {
    assert.equal(checkPulumiConfig(root).checkedFiles, 0)
    writeFileSync(
      path.join(root, 'Pulumi.yaml'),
      'name: demo\nruntime: nodejs\n',
    )
    assert.equal(runCheckPulumiConfigCli([], root), 0)
    assert.equal(runCheckPulumiConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'Pulumi.dev.yaml'),
      'config:\n  app:apiKey: raw-secret\n',
    )
    assert.equal(runCheckPulumiConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkPulumiConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-pulumi-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
