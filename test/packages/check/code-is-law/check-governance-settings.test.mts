import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkGovernanceProfileText,
  checkGovernanceSettings,
  runCheckGovernanceSettingsCli,
} from '../../../../packages/check/code-is-law/check-governance-settings.mts'

test('checkGovernanceProfileText validates JSON, schemaVersion, local $schema, and HTTPS URLs', () => {
  assert.deepEqual(
    checkGovernanceProfileText('a.json', '{bad', '.').map(v => v.rule),
    ['gov-invalid-json'],
  )
  assert.deepEqual(
    checkGovernanceProfileText('a.json', '[]', '.').map(v => v.rule),
    ['gov-invalid-json'],
  )

  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-govset-'))
  try {
    assert.equal(runCheckGovernanceSettingsCli([], root), 0)

    mkdirSync(path.join(root, 'settings/examples/subdir.json'), {
      recursive: true,
    })
    writeFileSync(path.join(root, 'settings/schema.json'), '{}\n')
    writeFileSync(path.join(root, 'settings/examples/README.md'), '# ok\n')
    writeFileSync(
      path.join(root, 'settings/examples/ok.json'),
      JSON.stringify({
        $schema: '../schema.json',
        schemaVersion: 1,
        docs: 'https://example.com',
      }),
    )
    assert.equal(checkGovernanceSettings(root).checkedFiles, 1)
    assert.equal(runCheckGovernanceSettingsCli([], root), 0)
    assert.equal(runCheckGovernanceSettingsCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'settings/examples/bad.json'),
      JSON.stringify({
        $schema: '../missing.json',
        schemaVersion: 0,
        url: 'http://insecure.example',
      }),
    )
    assert.deepEqual(
      checkGovernanceSettings(root).violations.map(v => v.rule),
      [
        'gov-invalid-schema-version',
        'gov-missing-schema-file',
        'gov-plaintext-url',
      ],
    )
    assert.equal(runCheckGovernanceSettingsCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-governance-settings.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkGovernanceSettings().ok, true)
})
