import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  DEFAULT_HARD_LINE_CAP,
  DEFAULT_SOFT_LINE_CAP,
  checkFileSizeText,
  checkFileSizes,
  runCheckFileSizeCli,
} from '../../../../packages/check/code-is-law/check-file-size.mts'

test('checkFileSizeText enforces 500-line soft cap, marker exemption, and 1000-line hard cap', () => {
  assert.equal(DEFAULT_SOFT_LINE_CAP, 500)
  assert.equal(DEFAULT_HARD_LINE_CAP, 1000)
  assert.equal(checkFileSizeText('a.mts', 'line\n'.repeat(100)), undefined)

  const overSoft = checkFileSizeText('soft.mts', 'x\n'.repeat(510))
  assert.equal(overSoft?.rule, 'exceeds-soft-line-cap')

  const markedSoft = checkFileSizeText(
    'marked.mts',
    `// max-file-lines: parser-table: cohesive dispatch table\n${'x\n'.repeat(550)}`,
  )
  assert.equal(markedSoft, undefined)

  const overHard = checkFileSizeText(
    'hard.mts',
    `// max-file-lines: parser-table: still too big\n${'x\n'.repeat(1005)}`,
  )
  assert.equal(overHard?.rule, 'exceeds-hard-line-cap')
})

test('checkFileSizes verifies every code-is-law module is under 500 lines', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-file-size-'))
  try {
    mkdirSync(path.join(root, 'packages/check/code-is-law'), {
      recursive: true,
    })
    writeFileSync(
      path.join(root, 'packages/check/code-is-law/ok.mts'),
      'export const ok = 1\n',
    )
    assert.equal(checkFileSizes(root).ok, true)
    assert.equal(runCheckFileSizeCli([], root), 0)
    assert.equal(runCheckFileSizeCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'packages/check/code-is-law/big.mts'),
      'export const x = 1\n'.repeat(510),
    )
    assert.equal(checkFileSizes(root).ok, false)
    assert.equal(runCheckFileSizeCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-file-size.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)

  const live = checkFileSizes()
  assert.equal(live.ok, true, JSON.stringify(live.violations))
  assert.ok(live.scannedFiles > 20)
})
