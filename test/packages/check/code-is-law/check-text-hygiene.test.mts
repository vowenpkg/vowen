import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkTextHygiene,
  checkTextHygieneContent,
  runCheckTextHygieneCli,
} from '../../../../packages/check/code-is-law/check-text-hygiene.mts'

test('checkTextHygieneContent catches BOM, CRLF, and Git conflict markers', () => {
  assert.deepEqual(
    checkTextHygieneContent('src/clean.mts', 'export const ok = true\n'),
    [],
  )

  const dirty = '\uFEFFline1\r\n<<<<<<< HEAD\nours\n>>>>>>> branch\n'
  assert.deepEqual(
    checkTextHygieneContent('src/dirty.mts', dirty).map(v => v.rule),
    ['utf8-bom', 'crlf-line-ending', 'git-conflict-marker'],
  )
})

test('checkTextHygiene scans temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-texthyg-'))
  try {
    mkdirSync(path.join(root, 'src'), { recursive: true })
    writeFileSync(path.join(root, 'src/a.mts'), 'export const a = 1\n')
    assert.equal(runCheckTextHygieneCli([], root), 0)
    assert.equal(runCheckTextHygieneCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'src/bad.mts'), 'const x = 1\r\n')
    assert.equal(runCheckTextHygieneCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-text-hygiene.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkTextHygiene().ok, true)
})
