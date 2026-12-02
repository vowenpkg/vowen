import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkApiSpecText,
  checkApiSpecs,
  runCheckApiSpecsCli,
} from '../../../../packages/check/code-is-law/check-api-specs.mts'

test('checkApiSpecText catches plaintext servers and hardcoded credentials', () => {
  const clean = [
    '# openapi',
    'servers:',
    '  - url: https://api.vowen.dev/v1',
    '  - url: http://localhost:3000',
  ].join('\n')
  assert.deepEqual(checkApiSpecText('openapi.yaml', clean), [])

  const bad = [
    'servers:',
    '  - url: http://api.prodservice.io/v1',
    '  example: Bearer abcdefghijklmnopqrstuvwxyz1234',
  ].join('\n')
  assert.deepEqual(
    checkApiSpecText('openapi.yaml', bad).map(v => v.rule),
    ['api-spec-plaintext-server', 'api-spec-hardcoded-secret'],
  )
})

test('checkApiSpecs runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-apispec-'))
  try {
    assert.equal(runCheckApiSpecsCli([], root), 0)

    writeFileSync(
      path.join(root, 'openapi.yaml'),
      'openapi: 3.1.0\nservers:\n  - url: https://api.vowen.dev\n',
    )
    assert.equal(checkApiSpecs(root).checkedFiles, 1)
    assert.equal(runCheckApiSpecsCli([], root), 0)
    assert.equal(runCheckApiSpecsCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'swagger.json'),
      JSON.stringify({ url: 'http://api.prodservice.io' }),
    )
    assert.equal(runCheckApiSpecsCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-api-specs.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkApiSpecs().ok, true)
})
