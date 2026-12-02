import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkGitignore,
  checkGitignoreText,
  runCheckGitignoreCli,
} from '../../../../packages/check/codify/check-gitignore.mts'

test('checkGitignoreText enforces deny-by-default, blocks broad extension globs and secret un-ignores', () => {
  assert.deepEqual(
    checkGitignoreText('# deny all\n*\n!*/\n!/src/\n!/src/**\n!.env.example\n'),
    [],
  )

  const bad = ['<<<<<<< HEAD', '!*.mts', '!.env', '!*.pem', 'dist/'].join('\n')
  assert.deepEqual(
    checkGitignoreText(bad).map(v => v.rule),
    [
      'gitignore-conflict-marker',
      'gitignore-broad-extension-glob',
      'gitignore-unignores-secret',
      'gitignore-unignores-secret',
      'gitignore-broad-extension-glob',
      'gitignore-not-deny-by-default',
      'gitignore-missing-required-ignore',
      'gitignore-missing-required-ignore',
    ],
  )
})

test('checkGitignore runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-gitignore-'))
  try {
    assert.equal(checkGitignore(root).present, false)
    assert.equal(runCheckGitignoreCli([], root), 0)

    writeFileSync(path.join(root, '.gitignore'), '*\n!*/\n!/src/\n!/src/**\n')
    assert.equal(runCheckGitignoreCli([], root), 0)
    assert.equal(runCheckGitignoreCli(['--json'], root), 0)

    writeFileSync(path.join(root, '.gitignore'), '!.env\n')
    assert.equal(runCheckGitignoreCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/codify/check-gitignore.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkGitignore().ok, true)
})
