import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkPatchContent,
  checkPatches,
  runCheckPatchesCli,
} from '../../../../packages/check/code-is-law/check-patches.mts'

test('checkPatchContent validates diff headers, personal paths, and conflict markers', () => {
  const clean = [
    '--- a/index.js',
    '+++ b/index.js',
    '@@ -1,1 +1,1 @@',
    '-const a = "/Users/jdoe/demo"',
    '+const a = 2',
  ].join('\n')
  assert.deepEqual(checkPatchContent('patches/demo.patch', clean), [])

  const bad = ['<<<<<<< HEAD', 'path: /Users/realperson/repo'].join('\n')
  assert.deepEqual(
    checkPatchContent('patches/bad.patch', bad).map(v => v.rule),
    ['patch-empty-or-invalid', 'patch-conflict-marker', 'patch-personal-path'],
  )
})

test('checkPatches scans temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-patches-'))
  try {
    assert.equal(runCheckPatchesCli([], root), 0)

    mkdirSync(path.join(root, 'patches'), { recursive: true })
    writeFileSync(
      path.join(root, 'patches/foo.patch'),
      '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n',
    )
    assert.equal(checkPatches(root).checkedPatches, 1)
    assert.equal(runCheckPatchesCli([], root), 0)
    assert.equal(runCheckPatchesCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'patches/empty.patch'), '')
    assert.equal(runCheckPatchesCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-patches.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkPatches().ok, true)
})
