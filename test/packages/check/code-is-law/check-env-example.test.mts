import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkEnvExample,
  checkEnvExampleText,
  runCheckEnvExampleCli,
} from '../../../../packages/check/code-is-law/check-env-example.mts'

test('checkEnvExampleText catches CRLF, invalid lines, duplicate keys, and real secrets', () => {
  const clean = ['# env template', 'API_KEY=your_api_key_here', 'PORT=3000'].join(
    '\n',
  )
  assert.deepEqual(checkEnvExampleText('.env.example', clean), [])

  const fakeAws = ['AKIA', 'IOSFODNN7REALKEY'].join('')
  const bad = [
    'NOT_AN_ASSIGNMENT',
    'PORT=3000',
    'PORT=4000',
    `AWS_KEY=${fakeAws}`,
  ].join('\r\n')
  assert.deepEqual(
    checkEnvExampleText('.env.example', bad).map(v => v.rule),
    [
      'env-example-crlf',
      'env-example-invalid-line',
      'env-example-duplicate-key',
      'env-example-real-secret',
    ],
  )
})

test('checkEnvExample runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-envex-'))
  try {
    assert.equal(runCheckEnvExampleCli([], root), 0)

    writeFileSync(path.join(root, '.env.example'), 'PORT=3000\n')
    assert.equal(checkEnvExample(root).checkedFiles, 1)
    assert.equal(runCheckEnvExampleCli([], root), 0)
    assert.equal(runCheckEnvExampleCli(['--json'], root), 0)

    writeFileSync(path.join(root, '.env.sample'), 'A=1\nA=2\n')
    assert.equal(runCheckEnvExampleCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-env-example.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkEnvExample().ok, true)
})
