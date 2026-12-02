import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkTemplateFileText,
  checkTemplateHygiene,
  runCheckTemplateHygieneCli,
} from '../../../../packages/check/code-is-law/check-template-hygiene.mts'

test('checkTemplateFileText catches broken JSON, conflict markers, and personal paths', () => {
  assert.deepEqual(
    checkTemplateFileText(
      'template/ok.json',
      '{"path":"/Users/jdoe/demo"}\n',
    ),
    [],
  )
  const bad = '{broken\n<<<<<<< HEAD\n/Users/realperson/repo\n'
  assert.deepEqual(
    checkTemplateFileText('template/bad.json', bad).map(v => v.rule),
    [
      'template-invalid-json',
      'template-conflict-marker',
      'template-personal-path',
    ],
  )
})

test('checkTemplateHygiene scans temp fixtures, respects size cap, and passes live Vowen', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-tplhyg-'))
  try {
    assert.equal(runCheckTemplateHygieneCli([], root), 0)

    mkdirSync(path.join(root, 'template/base'), { recursive: true })
    writeFileSync(path.join(root, 'template/base/a.json'), '{"ok":true}\n')
    assert.equal(checkTemplateHygiene(root, 'template', 4).scannedFiles, 0)
    assert.equal(runCheckTemplateHygieneCli([], root), 0)
    assert.equal(runCheckTemplateHygieneCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'template/base/bad.json'), '{bad')
    assert.equal(runCheckTemplateHygieneCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-template-hygiene.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkTemplateHygiene().ok, true)
})
