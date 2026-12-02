import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkVowenConfig,
  checkVowenConfigText,
  runCheckVowenConfigCli,
} from '../../../../packages/check/code-is-law/check-vowen-config.mts'

test('checkVowenConfigText validates schemaVersion, advisor-policy, and npm-workspace shapes', () => {
  assert.deepEqual(
    checkVowenConfigText('.vowen/config.json', '{bad').map(v => v.rule),
    ['vowen-invalid-json'],
  )
  assert.deepEqual(
    checkVowenConfigText('.vowen/config.json', '[]').map(v => v.rule),
    ['vowen-invalid-json'],
  )

  assert.deepEqual(
    checkVowenConfigText(
      '.vowen/advisor-policy.json',
      JSON.stringify({
        schemaVersion: 1,
        mode: 'advisor',
        advisor: { model: 'gpt-6' },
        triggers: ['hard'],
      }),
    ),
    [],
  )
  assert.deepEqual(
    checkVowenConfigText(
      '.vowen/advisor-policy.json',
      JSON.stringify({ schemaVersion: 0 }),
    ).map(v => v.rule),
    ['vowen-invalid-schema-version', 'vowen-invalid-advisor-policy'],
  )
  assert.deepEqual(
    checkVowenConfigText(
      '.vowen/npm-workspace.json',
      JSON.stringify({ schemaVersion: 1 }),
    ).map(v => v.rule),
    ['vowen-invalid-npm-workspace'],
  )
})

test('checkVowenConfig runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-vcfg-'))
  try {
    assert.equal(runCheckVowenConfigCli([], root), 0)

    mkdirSync(path.join(root, '.vowen'), { recursive: true })
    writeFileSync(
      path.join(root, '.vowen/config.json'),
      JSON.stringify({ schemaVersion: 1 }),
    )
    writeFileSync(
      path.join(root, '.vowen/npm-workspace.json'),
      JSON.stringify({ schemaVersion: 1, mainPackage: '@vowen/core' }),
    )
    assert.equal(checkVowenConfig(root).checkedFiles, 2)
    assert.equal(runCheckVowenConfigCli([], root), 0)
    assert.equal(runCheckVowenConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, '.vowen/config.json'),
      JSON.stringify({ schemaVersion: -1 }),
    )
    assert.equal(runCheckVowenConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-vowen-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkVowenConfig().ok, true)
})
