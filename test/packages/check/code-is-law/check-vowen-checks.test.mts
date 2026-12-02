import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkVowenCheckFileText,
  checkVowenChecks,
  runCheckVowenChecksCli,
} from '../../../../packages/check/code-is-law/check-vowen-checks.mts'

test('checkVowenCheckFileText validates JSON artifacts and JS/TS helpers', () => {
  assert.deepEqual(
    checkVowenCheckFileText('.vowen/checks/a.json', '{"ok":true}\n'),
    [],
  )
  assert.deepEqual(
    checkVowenCheckFileText('.vowen/checks/a.json', '{bad').map(v => v.rule),
    ['vowen-check-invalid-json'],
  )
  assert.deepEqual(
    checkVowenCheckFileText('.vowen/checks/a.mjs', 'export const x = 1\n'),
    [],
  )
  assert.deepEqual(
    checkVowenCheckFileText('.vowen/checks/bad.mjs', 'eval("1")\r\n').map(
      v => v.rule,
    ),
    ['vowen-check-crlf', 'vowen-check-unsafe-code'],
  )
})

test('checkVowenChecks runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-vchecks-'))
  try {
    assert.equal(runCheckVowenChecksCli([], root), 0)

    mkdirSync(path.join(root, '.vowen/checks/sub.json'), { recursive: true })
    writeFileSync(path.join(root, '.vowen/checks/notes.txt'), 'ignored\n')
    writeFileSync(path.join(root, '.vowen/checks/ok.json'), '{}\n')
    assert.equal(checkVowenChecks(root).checkedFiles, 1)
    assert.equal(runCheckVowenChecksCli([], root), 0)
    assert.equal(runCheckVowenChecksCli(['--json'], root), 0)

    writeFileSync(path.join(root, '.vowen/checks/bad.json'), '{oops')
    assert.equal(runCheckVowenChecksCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-vowen-checks.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkVowenChecks().ok, true)
})
