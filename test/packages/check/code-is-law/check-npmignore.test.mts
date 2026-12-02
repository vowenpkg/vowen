import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkNpmignore,
  checkNpmignoreText,
  runCheckNpmignoreCli,
} from '../../../../packages/check/code-is-law/check-npmignore.mts'

test('checkNpmignoreText catches CRLF, catch-alls, backslashes, duplicates, and sensitive un-ignores', () => {
  assert.deepEqual(
    checkNpmignoreText('.npmignore', '# ignore tests\ntest/\n*.test.ts\n'),
    [],
  )
  assert.deepEqual(
    checkNpmignoreText(
      '.npmignore',
      '*\r\nsrc\\tmp\r\ntest/\r\ntest/\r\n!.npmrc\r\n',
    ).map(v => v.rule),
    [
      'npmignore-crlf',
      'npmignore-catch-all',
      'npmignore-backslash-separator',
      'npmignore-duplicate-pattern',
      'npmignore-exposes-sensitive',
    ],
  )
})

test('checkNpmignore scans repo .npmignore files and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-npmignore-'))
  try {
    assert.equal(checkNpmignore(root).checkedFiles, 0)
    mkdirSync(path.join(root, 'pkg'), { recursive: true })
    writeFileSync(path.join(root, 'pkg/.npmignore'), 'test/\n')
    assert.equal(runCheckNpmignoreCli([], root), 0)
    assert.equal(runCheckNpmignoreCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'pkg/.npmignore'), '**\n')
    assert.equal(runCheckNpmignoreCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkNpmignore().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-npmignore.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
