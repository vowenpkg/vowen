import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkTsconfigText,
  checkTsconfigs,
  runCheckTsconfigCli,
  stripJsoncComments,
} from '../../../../packages/check/code-is-law/check-tsconfig.mts'

test('stripJsoncComments and checkTsconfigText validate JSONC and strict settings', () => {
  const jsonc = `{
    // line comment with "http://example.com"
    /* block comment */
    "compilerOptions": {
      "strict": true,
    },
  }`
  assert.deepEqual(JSON.parse(stripJsoncComments(jsonc)), {
    compilerOptions: { strict: true },
  })
  assert.deepEqual(checkTsconfigText('tsconfig.json', jsonc), [])

  assert.equal(
    checkTsconfigText('tsconfig.json', '{broken')[0]?.rule,
    'invalid-tsconfig',
  )
  assert.equal(
    checkTsconfigText('tsconfig.json', '[]')[0]?.rule,
    'invalid-tsconfig',
  )

  const relaxed = checkTsconfigText(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: { strict: false, noImplicitAny: false },
    }),
  )
  assert.deepEqual(
    relaxed.map(v => v.rule),
    ['tsconfig-strict-disabled', 'tsconfig-no-implicit-any-disabled'],
  )
})

test('checkTsconfigs scans root and .config/ tsconfigs and passes on live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-tsconfig-'))
  try {
    assert.equal(checkTsconfigs(root).checkedConfigs, 0)
    mkdirSync(path.join(root, '.config'), { recursive: true })
    writeFileSync(
      path.join(root, '.config/tsconfig.base.json'),
      '{"compilerOptions":{"strict":true}}\n',
    )
    assert.equal(checkTsconfigs(root).ok, true)
    assert.equal(runCheckTsconfigCli([], root), 0)
    assert.equal(runCheckTsconfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'tsconfig.json'),
      '{"compilerOptions":{"strict":false}}\n',
    )
    assert.equal(checkTsconfigs(root).ok, false)
    assert.equal(runCheckTsconfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-tsconfig.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)

  const live = checkTsconfigs()
  assert.equal(live.ok, true)
  assert.ok(live.checkedConfigs > 0)
})
