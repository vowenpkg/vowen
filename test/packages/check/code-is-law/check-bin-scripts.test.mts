import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkBinScriptContent,
  checkBinScripts,
  runCheckBinScriptsCli,
} from '../../../../packages/check/code-is-law/check-bin-scripts.mts'

test('checkBinScriptContent catches BOM, missing shebang, and CRLF', () => {
  assert.deepEqual(
    checkBinScriptContent('bin/cli.mts', '#!/usr/bin/env node\nconsole.log(1)\n'),
    [],
  )
  assert.deepEqual(
    checkBinScriptContent('bin/bad.mts', '\uFEFFconsole.log(1)\r\n').map(
      v => v.rule,
    ),
    ['bin-utf8-bom', 'bin-missing-shebang', 'bin-crlf'],
  )
})

test('checkBinScripts runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-bin-'))
  try {
    assert.equal(runCheckBinScriptsCli([], root), 0)

    mkdirSync(path.join(root, 'bin/nested'), { recursive: true })
    writeFileSync(path.join(root, 'bin/cli.mts'), '#!/usr/bin/env node\n')
    assert.equal(checkBinScripts(root).checkedFiles, 1)
    assert.equal(runCheckBinScriptsCli([], root), 0)
    assert.equal(runCheckBinScriptsCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'bin/bad.mts'), 'console.log(1)\n')
    assert.equal(runCheckBinScriptsCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-bin-scripts.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkBinScripts().ok, true)
})
