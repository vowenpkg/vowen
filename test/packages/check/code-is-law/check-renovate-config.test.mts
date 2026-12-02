import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkRenovateConfig,
  checkRenovateConfigText,
  runCheckRenovateConfigCli,
} from '../../../../packages/check/code-is-law/check-renovate-config.mts'

test('checkRenovateConfigText catches invalid JSON, plaintext URLs, and ignoreTests', () => {
  assert.deepEqual(
    checkRenovateConfigText('renovate.json', '{bad').map(v => v.rule),
    ['renovate-invalid-json'],
  )
  assert.deepEqual(
    checkRenovateConfigText('renovate.json', '[]').map(v => v.rule),
    ['renovate-invalid-json'],
  )
  assert.deepEqual(
    checkRenovateConfigText(
      'renovate.json',
      JSON.stringify({
        extends: ['config:recommended'],
        packageRules: [{ minimumReleaseAge: '7 days' }],
      }),
    ),
    [],
  )
  assert.deepEqual(
    checkRenovateConfigText(
      'renovate.json',
      JSON.stringify({
        registryUrls: ['http://registry.example.com'],
        packageRules: [{ ignoreTests: true }],
      }),
    ).map(v => v.rule),
    ['renovate-plaintext-url', 'renovate-ignore-tests'],
  )
})

test('checkRenovateConfig runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-renovate-'))
  try {
    assert.equal(runCheckRenovateConfigCli([], root), 0)

    mkdirSync(path.join(root, '.github'), { recursive: true })
    writeFileSync(
      path.join(root, '.github/renovate.json'),
      JSON.stringify({ extends: ['config:recommended'] }),
    )
    assert.equal(checkRenovateConfig(root).checkedFiles, 1)
    assert.equal(runCheckRenovateConfigCli([], root), 0)
    assert.equal(runCheckRenovateConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'renovate.json'),
      JSON.stringify({ ignoreTests: true }),
    )
    assert.equal(runCheckRenovateConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-renovate-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkRenovateConfig().ok, true)
})
