import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  executeUntrackActions,
  formatUntrackAction,
  planUntrackActions,
} from '../../../../.vowen/scripts/checks/untrack-offenders.mts'

test('planUntrackActions returns empty array when offenders list is empty', () => {
  assert.deepEqual(planUntrackActions([], 'rm-cached'), [])
  assert.deepEqual(planUntrackActions([], 'force-remove'), [])
  assert.deepEqual(planUntrackActions([], 'move-to-plans'), [])
})

test('planUntrackActions plans rm-cached and force-remove per offender', () => {
  assert.deepEqual(planUntrackActions(['a.txt', 'dir/b.txt'], 'rm-cached'), [
    { cmd: 'git', args: ['rm', '--cached', '--', 'a.txt'] },
    { cmd: 'git', args: ['rm', '--cached', '--', 'dir/b.txt'] },
  ])

  assert.deepEqual(
    planUntrackActions(['sub/mod', 'ignored.log'], 'force-remove'),
    [
      {
        cmd: 'git',
        args: ['update-index', '--force-remove', '--', 'sub/mod'],
      },
      {
        cmd: 'git',
        args: ['update-index', '--force-remove', '--', 'ignored.log'],
      },
    ],
  )
})

test('planUntrackActions plans move-to-plans with default and custom plansDir', () => {
  assert.deepEqual(
    planUntrackActions(['PLAN.md', 'NOTES.md'], 'move-to-plans'),
    [
      { cmd: 'mkdir', args: ['-p', '.claude/plans'] },
      { cmd: 'git', args: ['rm', '--cached', '--', 'PLAN.md'] },
      { cmd: 'mv', args: ['PLAN.md', '.claude/plans/'] },
      { cmd: 'git', args: ['rm', '--cached', '--', 'NOTES.md'] },
      { cmd: 'mv', args: ['NOTES.md', '.claude/plans/'] },
    ],
  )

  assert.deepEqual(
    planUntrackActions(['PLAN.md'], 'move-to-plans', {
      plansDir: 'custom/plans',
    }),
    [
      { cmd: 'mkdir', args: ['-p', 'custom/plans'] },
      { cmd: 'git', args: ['rm', '--cached', '--', 'PLAN.md'] },
      { cmd: 'mv', args: ['PLAN.md', 'custom/plans/'] },
    ],
  )

  assert.deepEqual(
    planUntrackActions(['PLAN.md'], 'move-to-plans', {
      plansDir: undefined,
    }),
    [
      { cmd: 'mkdir', args: ['-p', '.claude/plans'] },
      { cmd: 'git', args: ['rm', '--cached', '--', 'PLAN.md'] },
      { cmd: 'mv', args: ['PLAN.md', '.claude/plans/'] },
    ],
  )
})

test('formatUntrackAction renders command and space-joined args', () => {
  assert.equal(
    formatUntrackAction({
      cmd: 'git',
      args: ['rm', '--cached', '--', 'file.md'],
    }),
    'git rm --cached -- file.md',
  )
  assert.equal(formatUntrackAction({ cmd: 'pwd', args: [] }), 'pwd ')
})

test('executeUntrackActions runs actions in cwd and reports zero failures when all pass', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'vowen-untrack-ok-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const failures = executeUntrackActions(
    [
      { cmd: 'mkdir', args: ['-p', 'nested/plans'] },
      {
        cmd: process.execPath,
        args: ['-e', 'process.exit(0)'],
      },
    ],
    dir,
  )

  assert.deepEqual(failures, [])
  assert.equal(existsSync(path.join(dir, 'nested/plans')), true)
})

test('executeUntrackActions collects failures with stderr, exit status fallback, and missing binary', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'vowen-untrack-fail-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const stderrAction = {
    cmd: process.execPath,
    args: ['-e', 'process.stderr.write("  bad path\\n"); process.exit(2)'],
  }
  const silentFailAction = {
    cmd: process.execPath,
    args: ['-e', 'process.exit(3)'],
  }
  const missingBinAction = {
    cmd: path.join(dir, 'no-such-binary'),
    args: [],
  }

  const failures = executeUntrackActions(
    [
      { cmd: process.execPath, args: ['-e', 'process.exit(0)'] },
      stderrAction,
      silentFailAction,
      missingBinAction,
    ],
    dir,
  )

  assert.deepEqual(failures, [
    { action: stderrAction, detail: 'bad path' },
    { action: silentFailAction, detail: 'exit status 3' },
    { action: missingBinAction, detail: 'exit status null' },
  ])
})
