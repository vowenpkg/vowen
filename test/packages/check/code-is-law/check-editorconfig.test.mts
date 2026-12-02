import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkEditorconfig,
  checkEditorconfigText,
  runCheckEditorconfigCli,
} from '../../../../packages/check/code-is-law/check-editorconfig.mts'

test('checkEditorconfigText catches crlf and utf-8-bom directives', () => {
  const clean = [
    '# editorconfig',
    '; semicolon comment',
    'root = true',
    '[*]',
    'end_of_line = lf',
    'charset = utf-8',
  ].join('\n')
  assert.deepEqual(checkEditorconfigText(clean), [])

  const bad = ['[*]', 'end_of_line = crlf', 'charset = utf-8-bom'].join('\n')
  assert.deepEqual(
    checkEditorconfigText(bad).map(v => v.rule),
    ['editorconfig-crlf-eol', 'editorconfig-utf8-bom'],
  )
})

test('checkEditorconfig runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-ecfg-'))
  try {
    assert.equal(checkEditorconfig(root).present, false)
    assert.equal(runCheckEditorconfigCli([], root), 0)

    writeFileSync(
      path.join(root, '.editorconfig'),
      'root = true\n[*]\nend_of_line = lf\ncharset = utf-8\n',
    )
    assert.equal(checkEditorconfig(root).present, true)
    assert.equal(runCheckEditorconfigCli([], root), 0)
    assert.equal(runCheckEditorconfigCli(['--json'], root), 0)

    writeFileSync(path.join(root, '.editorconfig'), '[*]\nend_of_line = crlf\n')
    assert.equal(runCheckEditorconfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-editorconfig.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkEditorconfig().ok, true)
})
