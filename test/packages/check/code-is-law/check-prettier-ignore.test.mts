import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkPrettierIgnore,
  checkPrettierIgnoreText,
  runCheckPrettierIgnoreCli,
} from '../../../../packages/check/code-is-law/check-prettier-ignore.mts'

test('checkPrettierIgnoreText catches CRLF, catch-all, duplicates, backslashes, and unanchored .config/ globs', () => {
  assert.deepEqual(
    checkPrettierIgnoreText(
      '.config/.prettierignore',
      '# comment\n**/dist/**\n!**/src/keep.ts\n',
    ),
    [],
  )
  assert.deepEqual(
    checkPrettierIgnoreText(
      '.config/.prettierignore',
      '*\r\ndist\\out\r\n**/a/**\r\n**/a/**\r\nupstream/**\r\n',
    ).map(v => v.rule),
    [
      'prettierignore-crlf',
      'prettierignore-catch-all',
      'prettierignore-backslash-separator',
      'prettierignore-duplicate-pattern',
      'prettierignore-unanchored-config-glob',
    ],
  )
})

test('checkPrettierIgnore runs on fixtures, CLI, and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-prettierignore-'))
  try {
    assert.equal(checkPrettierIgnore(root).checkedFiles, 0)
    mkdirSync(path.join(root, '.config'), { recursive: true })
    writeFileSync(
      path.join(root, '.config/.prettierignore'),
      '**/dist/**\n',
    )
    assert.equal(runCheckPrettierIgnoreCli([], root), 0)
    assert.equal(runCheckPrettierIgnoreCli(['--json'], root), 0)

    writeFileSync(path.join(root, '.prettierignore'), '**/*\n')
    assert.equal(runCheckPrettierIgnoreCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkPrettierIgnore().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-prettier-ignore.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
