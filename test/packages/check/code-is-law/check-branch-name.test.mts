import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import {
  checkBranchName,
  runCheckBranchNameCli,
} from '../../../../packages/check/code-is-law/check-branch-name.mts'

test('checkBranchName enforces lowercase kebab/slash naming, no AI marks, and --for-pr default guard', () => {
  assert.equal(checkBranchName('feat/perf-regression-gate').ok, true)
  assert.equal(checkBranchName('main').ok, true)
  assert.equal(
    checkBranchName('main', { forPr: true }).violations[0]?.rule,
    'pr-from-default-branch',
  )
  assert.equal(checkBranchName('').violations[0]?.rule, 'empty-branch-name')
  assert.equal(
    checkBranchName('claude/fix-bug').violations[0]?.rule,
    'branch-ai-tool-mark',
  )
  assert.equal(
    checkBranchName('Bad_Branch//name.lock').violations[0]?.rule,
    'invalid-branch-format',
  )
})

test('check-branch-name CLI supports --branch, --for-pr, --json, and --describe', () => {
  assert.equal(runCheckBranchNameCli(['--branch', 'fix/a-b']), 0)
  assert.equal(runCheckBranchNameCli(['--branch', 'fix/a-b', '--json']), 0)
  assert.equal(
    runCheckBranchNameCli(['--branch', 'main', '--for-pr']),
    1,
  )
  // Auto-detect current git branch on live Vowen repo
  assert.equal(runCheckBranchNameCli([]), 0)

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-branch-name.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
