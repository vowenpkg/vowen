import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkErasableTs,
  checkErasableTsText,
  runCheckErasableTsCli,
} from '../../../../packages/check/code-is-law/check-erasable-ts.mts'

test('checkErasableTsText catches enum, const enum, and namespace declarations', () => {
  assert.deepEqual(
    checkErasableTsText(
      'src/ok.mts',
      'export const MODE = { A: "a" } as const\nexport type Mode = "a" | "b"\n',
    ),
    [],
  )
  assert.deepEqual(
    checkErasableTsText(
      'src/bad.mts',
      'export const enum Kind { A }\nnamespace Foo { export const x = 1 }\n',
    ).map(v => v.rule),
    ['non-erasable-enum', 'non-erasable-namespace'],
  )
})

test('checkErasableTs scans temp fixtures and passes live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-erasable-'))
  try {
    assert.equal(runCheckErasableTsCli([], root), 0)

    mkdirSync(path.join(root, 'src'), { recursive: true })
    writeFileSync(path.join(root, 'src/ok.mts'), 'export const ok = 1\n')
    assert.equal(runCheckErasableTsCli([], root), 0)
    assert.equal(runCheckErasableTsCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'src/bad.mts'), 'export enum Bad { X }\n')
    assert.equal(runCheckErasableTsCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-erasable-ts.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkErasableTs().ok, true)
})
