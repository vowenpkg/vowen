import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkTestHygiene,
  runCheckTestHygieneCli,
  scanTestHygieneText,
} from '../../../../packages/check/code-is-law/check-test-hygiene.mts'

test('scanTestHygieneText catches .only() in tests and debugger statements everywhere', () => {
  assert.deepEqual(
    scanTestHygieneText('test/ok.test.mts', '// test.only()\ntest("ok", () => {})\n', true),
    [],
  )
  const hits = scanTestHygieneText(
    'test/bad.test.mts',
    'test.only("focused", () => {\n  debugger;\n})\n',
    true,
  )
  assert.deepEqual(
    hits.map(v => v.rule),
    ['focused-test-only', 'debugger-statement'],
  )
})

test('checkTestHygiene scans repo roots and passes cleanly on live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-test-hygiene-'))
  try {
    mkdirSync(path.join(root, 'test'), { recursive: true })
    mkdirSync(path.join(root, 'src'), { recursive: true })
    writeFileSync(path.join(root, 'test/a.test.mts'), 'test("ok", () => {})\n')
    writeFileSync(path.join(root, 'src/a.mts'), 'export const a = 1\n')
    assert.equal(checkTestHygiene(root).ok, true)
    assert.equal(runCheckTestHygieneCli([], root), 0)
    assert.equal(runCheckTestHygieneCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'test/a.test.mts'),
      'describe.only("bad", () => {})\n',
    )
    assert.equal(checkTestHygiene(root).ok, false)
    assert.equal(runCheckTestHygieneCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-test-hygiene.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)

  const live = checkTestHygiene()
  assert.equal(live.ok, true)
  assert.ok(live.scannedFiles > 0)
})
