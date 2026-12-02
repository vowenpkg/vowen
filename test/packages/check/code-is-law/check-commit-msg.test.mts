import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkCommitMessage,
  runCheckCommitMsgCli,
} from '../../../../packages/check/code-is-law/check-commit-msg.mts'

test('checkCommitMessage enforces Conventional Commits, lowercase subject, no WIP/fixup, and no AI attribution', () => {
  assert.equal(checkCommitMessage('feat(cli): add regression check').ok, true)
  assert.equal(checkCommitMessage('chore: initial commit\n# git comment').ok, true)

  assert.equal(
    checkCommitMessage('').violations[0]?.rule,
    'empty-commit-message',
  )
  assert.equal(
    checkCommitMessage('fixup! feat: old').violations[0]?.rule,
    'commit-wip-or-fixup',
  )
  assert.equal(
    checkCommitMessage('WIP: half done').violations[0]?.rule,
    'commit-wip-or-fixup',
  )
  assert.equal(
    checkCommitMessage('updated readme').violations[0]?.rule,
    'invalid-conventional-commit',
  )
  assert.equal(
    checkCommitMessage('fix(api): Capitalized start').violations[0]?.rule,
    'commit-uppercase-subject',
  )
  assert.equal(
    checkCommitMessage(
      'feat: add gate\n\nCo-Authored-By: Claude <noreply@anthropic.com>',
    ).violations[0]?.rule,
    'commit-ai-attribution',
  )
})

test('check-commit-msg CLI supports --message, --file, --json, and --describe', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-commit-msg-'))
  try {
    const filePath = path.join(root, 'COMMIT_EDITMSG')
    writeFileSync(filePath, 'fix(perf): salvage hot path\n', 'utf8')
    assert.equal(runCheckCommitMsgCli(['--file', filePath]), 0)
    assert.equal(
      runCheckCommitMsgCli(['--message', 'feat: ok', '--json']),
      0,
    )
    assert.equal(runCheckCommitMsgCli(['--message', 'Bad commit']), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-commit-msg.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
