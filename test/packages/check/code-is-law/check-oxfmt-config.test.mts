import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkOxfmtConfig,
  checkOxfmtConfigText,
  runCheckOxfmtConfigCli,
} from '../../../../packages/check/code-is-law/check-oxfmt-config.mts'

test('checkOxfmtConfigText catches invalid JSON and style drift', () => {
  assert.deepEqual(
    checkOxfmtConfigText('.oxfmtrc.json', '{bad').map(v => v.rule),
    ['oxfmt-invalid-json'],
  )
  assert.deepEqual(
    checkOxfmtConfigText('.oxfmtrc.json', '[]').map(v => v.rule),
    ['oxfmt-invalid-json'],
  )

  assert.deepEqual(
    checkOxfmtConfigText(
      '.oxfmtrc.json',
      JSON.stringify({
        useTabs: false,
        tabWidth: 2,
        semi: false,
        singleQuote: true,
      }),
    ),
    [],
  )
  assert.deepEqual(
    checkOxfmtConfigText(
      '.oxfmtrc.json',
      JSON.stringify({
        useTabs: true,
        tabWidth: 4,
        semi: true,
        singleQuote: false,
      }),
    ).map(v => v.rule),
    [
      'oxfmt-style-drift',
      'oxfmt-style-drift',
      'oxfmt-style-drift',
      'oxfmt-style-drift',
    ],
  )
})

test('checkOxfmtConfig runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-oxfmt-'))
  try {
    assert.equal(runCheckOxfmtConfigCli([], root), 0)

    mkdirSync(path.join(root, '.config'), { recursive: true })
    writeFileSync(
      path.join(root, '.oxfmtrc.json'),
      JSON.stringify({ useTabs: false, tabWidth: 2, semi: false }),
    )
    assert.equal(runCheckOxfmtConfigCli([], root), 0)
    assert.equal(runCheckOxfmtConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, '.config/oxfmtrc.json'),
      JSON.stringify({ semi: true }),
    )
    assert.equal(runCheckOxfmtConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-oxfmt-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkOxfmtConfig().ok, true)
})
