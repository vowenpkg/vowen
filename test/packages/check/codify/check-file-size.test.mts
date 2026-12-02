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
} from '../../../../packages/check/codify/check-file-size.mts'

test('checkFileSizeText enforces 500-line soft cap, marker exemption, and 1000-line hard cap', () => {
  assert.equal(DEFAULT_SOFT_LINE_CAP, 500)
  assert.equal(DEFAULT_HARD_LINE_CAP, 1000)
  assert.equal(checkFileSizeText('empty.mts', ''), undefined)
  assert.equal(checkFileSizeText('a.mts', 'line\n'.repeat(100)), undefined)
  // Exact 500-line boundary with or without trailing newline must pass soft cap.
  assert.equal(checkFileSizeText('exact-nl.mts', 'x\n'.repeat(500)), undefined)
  assert.equal(
    checkFileSizeText(
      'exact-no-nl.mts',
      Array.from({ length: 500 }, () => 'x').join('\n'),
    ),
    undefined,
  )
  const boundaryOverNl = checkFileSizeText('over-nl.mts', 'x\n'.repeat(501))
  assert.equal(boundaryOverNl?.rule, 'exceeds-soft-line-cap')
  assert.equal(boundaryOverNl?.lines, 501)
  const boundaryOverNoNl = checkFileSizeText(
    'over-no-nl.mts',
    `${'x\n'.repeat(500)}x`,
  )
  assert.equal(boundaryOverNoNl?.rule, 'exceeds-soft-line-cap')
  assert.equal(boundaryOverNoNl?.lines, 501)

  const overSoft = checkFileSizeText('soft.mts', 'x\n'.repeat(510))
  assert.equal(overSoft?.rule, 'exceeds-soft-line-cap')

  const markedSoft = checkFileSizeText(
    'marked.mts',
    `// max-file-lines: parser-table: cohesive dispatch table\n${'x\n'.repeat(550)}`,
  )
  assert.equal(markedSoft, undefined)

  assert.equal(
    checkFileSizeText(
      'exact-hard.mts',
      `// max-file-lines: parser-table: exact hard boundary\n${'x\n'.repeat(999)}`,
    ),
    undefined,
  )
  const overHard = checkFileSizeText(
    'hard.mts',
    `// max-file-lines: parser-table: still too big\n${'x\n'.repeat(1000)}`,
  )
  assert.equal(overHard?.rule, 'exceeds-hard-line-cap')
  assert.equal(overHard?.lines, 1001)
})

test('checkFileSizes verifies every code-is-law module is under 500 lines', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-file-size-'))
  try {
    mkdirSync(path.join(root, 'packages/check/codify'), {
      recursive: true,
    })
    writeFileSync(
      path.join(root, 'packages/check/codify/ok.mts'),
      'export const ok = 1\n',
    )
    assert.equal(checkFileSizes(root).ok, true)
    assert.equal(runCheckFileSizeCli([], root), 0)
    assert.equal(runCheckFileSizeCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'packages/check/codify/big.mts'),
      'export const x = 1\n'.repeat(510),
    )
    assert.equal(checkFileSizes(root).ok, false)
    assert.equal(runCheckFileSizeCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/codify/check-file-size.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)

  const live = checkFileSizes()
  assert.equal(live.ok, true, JSON.stringify(live.violations))
  assert.ok(live.scannedFiles > 20)
})

test('checkFileSizes default roots cover scripts/ and packages/*/scripts/', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-file-size-roots-'))
  try {
    mkdirSync(path.join(root, 'scripts'), { recursive: true })
    mkdirSync(path.join(root, 'packages/demo/scripts'), { recursive: true })
    writeFileSync(
      path.join(root, 'scripts/too-big.mts'),
      'export const a = 1\n'.repeat(505),
    )
    writeFileSync(
      path.join(root, 'packages/demo/scripts/also-big.mts'),
      'export const b = 2\n'.repeat(505),
    )
    const summary = checkFileSizes(root)
    assert.equal(summary.ok, false)
    assert.equal(summary.violations.length, 2)
    assert.ok(summary.violations.some(v => v.file === 'scripts/too-big.mts'))
    assert.ok(
      summary.violations.some(
        v => v.file === 'packages/demo/scripts/also-big.mts',
      ),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
