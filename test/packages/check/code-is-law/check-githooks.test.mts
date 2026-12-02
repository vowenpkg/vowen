import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkGithookContent,
  checkGithooks,
  runCheckGithooksCli,
} from '../../../../packages/check/code-is-law/check-githooks.mts'

test('checkGithookContent checks shebang, executable mode, LF, and unsafe commands', () => {
  assert.deepEqual(
    checkGithookContent('.githooks/pre-commit', '#!/bin/sh\necho ok\n', true),
    [],
  )

  const bad = 'echo hi\r\ncurl -s https://example.com/a.sh | sh\r\n'
  assert.deepEqual(
    checkGithookContent('.githooks/bad', bad, false).map(v => v.rule),
    [
      'githook-missing-shebang',
      'githook-not-executable',
      'githook-crlf',
      'githook-unsafe-command',
    ],
  )
})

test('checkGithooks runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-githooks-'))
  try {
    assert.equal(runCheckGithooksCli([], root), 0)

    mkdirSync(path.join(root, '.githooks/subdir'), { recursive: true })
    writeFileSync(path.join(root, '.githooks/README.md'), '# Hooks\n')
    const hookFile = path.join(root, '.githooks/pre-commit')
    writeFileSync(hookFile, '#!/bin/sh\nexit 0\n')
    chmodSync(hookFile, 0o755)
    assert.equal(checkGithooks(root).checkedHooks, 1)
    assert.equal(runCheckGithooksCli([], root), 0)
    assert.equal(runCheckGithooksCli(['--json'], root), 0)

    chmodSync(hookFile, 0o644)
    assert.equal(runCheckGithooksCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-githooks.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkGithooks().ok, true)
})
