import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import { logWorktreeSweepResult } from '../../../../../.vowen/scripts/worktree/sweep/output.mts'
import type { WorktreeSweepResult } from '../../../../../.vowen/scripts/worktree-sweep.mts'

function captureOutput(t: test.TestContext) {
  const stdout: string[] = []
  const stderr: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: unknown) => {
    stdout.push(String(chunk))
    return true
  })
  t.mock.method(process.stderr, 'write', (chunk: unknown) => {
    stderr.push(String(chunk))
    return true
  })
  return { stderr, stdout }
}

test('logWorktreeSweepResult formats warnings, errors, landings, verdicts, and retained files', t => {
  const { stderr, stdout } = captureOutput(t)

  const result: WorktreeSweepResult = {
    warnings: ['warn-one'],
    errors: ['err-one'],
    landings: [
      {
        candidatePath: '/wt/planned',
        status: 'planned',
        commits: ['abc'],
        tip: '1111111',
      } as never,
      {
        candidatePath: '/wt/landed',
        status: 'landed',
        commits: ['def', 'ghi'],
      } as never,
      {
        candidatePath: '/wt/contained',
        status: 'already-contained',
        commits: ['jkl'],
        tip: '2222222',
      } as never,
      {
        candidatePath: '/wt/held',
        status: 'held',
        reason: 'dirty',
        commits: [],
      } as never,
      {
        candidatePath: '/wt/held-no-reason',
        status: 'held',
        commits: [],
      } as never,
    ],
    removed: ['/wt/removed'],
    verdicts: [
      {
        entry: { path: '/wt/primary', locked: false, prunable: false },
        keep: 'primary',
      },
      {
        entry: { path: '/wt/dirty', locked: false, prunable: false },
        keep: 'dirty',
      },
      {
        entry: { path: '/wt/removed', locked: false, prunable: false },
      },
      {
        entry: { path: '/wt/removable', locked: false, prunable: false },
      },
    ],
    retainedFiles: [
      {
        candidatePath: '/wt/ret-1',
        paths: ['a.txt', 'b.txt'],
        retainedCommit: '3333333',
        removedPaths: ['old.txt'],
      },
      {
        candidatePath: '/wt/ret-2',
        paths: ['c.txt'],
        retainedCommit: '4444444',
        removedPaths: [],
      },
    ],
  }

  logWorktreeSweepResult(result)

  assert.deepEqual(stderr, ['warn-one\n', 'err-one\n'])
  assert.deepEqual(stdout, [
    '/wt/planned: planned 1 commit(s) at 1111111\n',
    '/wt/landed: landed 2 commit(s)\n',
    '/wt/contained: already contained 1 commit(s) at 2222222\n',
    '/wt/held: held (dirty)\n',
    '/wt/dirty: has uncommitted changes\n',
    '/wt/removed: removed\n',
    '/wt/removable: removable\n',
    '/wt/ret-1: retained a.txt, b.txt at 3333333; removed old.txt\n',
    '/wt/ret-2: retained c.txt at 4444444\n',
  ])
})

test('logWorktreeSweepResult handles omitted optional arrays', t => {
  const { stderr, stdout } = captureOutput(t)

  logWorktreeSweepResult({
    errors: [],
    removed: [],
    verdicts: [],
  })

  assert.deepEqual(stderr, [])
  assert.deepEqual(stdout, [])
})
