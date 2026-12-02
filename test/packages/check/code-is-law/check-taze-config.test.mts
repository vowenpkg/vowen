import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkTazeConfig,
  checkTazeConfigText,
  runCheckTazeConfigCli,
} from '../../../../packages/check/code-is-law/check-taze-config.mts'

test('checkTazeConfigText catches interactive mode, zero maturityPeriod, and zero timeout', () => {
  assert.deepEqual(
    checkTazeConfigText(
      '.config/taze.config.mts',
      'export default { interactive: false, maturityPeriod: 7, requestTimeout: 30_000 }\n',
    ),
    [],
  )
  assert.deepEqual(
    checkTazeConfigText(
      '.config/taze.config.mts',
      'export default { interactive: true, maturityPeriod: 0, requestTimeout: 0 }\n',
    ).map(v => v.rule),
    [
      'taze-interactive-enabled',
      'taze-zero-maturity-period',
      'taze-disabled-timeout',
    ],
  )
})

test('checkTazeConfig rejects root taze config and validates live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-taze-'))
  try {
    assert.equal(checkTazeConfig(root).checkedFiles, 0)
    mkdirSync(path.join(root, '.config'), { recursive: true })
    writeFileSync(
      path.join(root, '.config/taze.config.mts'),
      'export default { interactive: false, maturityPeriod: 7 }\n',
    )
    assert.equal(runCheckTazeConfigCli([], root), 0)
    assert.equal(runCheckTazeConfigCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'taze.config.mts'), 'export default {}\n')
    assert.equal(runCheckTazeConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkTazeConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-taze-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
