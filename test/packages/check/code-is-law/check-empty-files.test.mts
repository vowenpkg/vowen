import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkEmptyFiles,
  runCheckEmptyFilesCli,
} from '../../../../packages/check/code-is-law/check-empty-files.mts'

test('checkEmptyFiles catches 0-byte source/doc files and passes live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-empty-'))
  try {
    assert.equal(runCheckEmptyFilesCli([], root), 0)

    mkdirSync(path.join(root, 'src'), { recursive: true })
    writeFileSync(path.join(root, 'src/ok.mts'), 'export const a = 1\n')
    assert.equal(checkEmptyFiles(root).scannedFiles, 1)
    assert.equal(runCheckEmptyFilesCli([], root), 0)
    assert.equal(runCheckEmptyFilesCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'src/empty.mts'), '')
    assert.equal(checkEmptyFiles(root).violations[0]?.rule, 'empty-source-file')
    assert.equal(runCheckEmptyFilesCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-empty-files.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkEmptyFiles().ok, true)
})
