import assert from 'node:assert/strict'
import test from 'node:test'

import { REPO_ROOT } from '../../../../../.vowen/scripts/paths.mts'
import {
  MAX_WORKTREE_SWEEP_BUDGET_MS,
  WORKTREE_REMOVAL_RECOVERY_RESERVE_MS,
} from '../../../../../.vowen/scripts/worktree/command.mts'
import {
  DEFAULT_WORKTREE_SWEEP_BUDGET_MS,
  parseWorktreeSweepArgs,
  validateSweepConfig,
} from '../../../../../.vowen/scripts/worktree/sweep/args.mts'

test('DEFAULT_WORKTREE_SWEEP_BUDGET_MS matches expected default', () => {
  assert.equal(DEFAULT_WORKTREE_SWEEP_BUDGET_MS, 120_000)
})

test('validateSweepConfig validates budget, staleDays, landing, retained paths, and reviewed discard', () => {
  assert.equal(
    validateSweepConfig({
      repoRoot: REPO_ROOT,
    }),
    undefined,
  )

  for (const invalidConfig of [
    { budgetMs: 0, repoRoot: REPO_ROOT },
    { budgetMs: -1, repoRoot: REPO_ROOT },
    { budgetMs: Number.POSITIVE_INFINITY, repoRoot: REPO_ROOT },
    { budgetMs: MAX_WORKTREE_SWEEP_BUDGET_MS + 1, repoRoot: REPO_ROOT },
    { repoRoot: REPO_ROOT, staleDays: -1 },
    { repoRoot: REPO_ROOT, staleDays: Number.NaN },
  ]) {
    assert.equal(
      validateSweepConfig(invalidConfig),
      'invalid worktree sweep budget or age',
    )
  }

  assert.equal(
    validateSweepConfig({
      budgetMs: WORKTREE_REMOVAL_RECOVERY_RESERVE_MS + 5000,
      fix: true,
      land: true,
      repoRoot: REPO_ROOT,
    }),
    'worktree landing requires more than 35 seconds for verified cleanup',
  )

  assert.equal(
    validateSweepConfig({
      budgetMs: WORKTREE_REMOVAL_RECOVERY_RESERVE_MS + 5001,
      fix: true,
      land: true,
      repoRoot: REPO_ROOT,
    }),
    undefined,
  )

  assert.equal(
    validateSweepConfig({
      budgetMs: 10_000,
      fix: false,
      land: true,
      repoRoot: REPO_ROOT,
    }),
    undefined,
  )

  assert.equal(
    validateSweepConfig({
      reconcileRetainedPaths: ['notes/keep.txt'],
      repoRoot: REPO_ROOT,
    }),
    'retained-file reconciliation requires --candidate',
  )

  assert.equal(
    validateSweepConfig({
      discardReviewed: true,
      repoRoot: REPO_ROOT,
    }),
    'reviewed discard requires one candidate worktree path',
  )

  assert.equal(
    validateSweepConfig({
      candidatePath: '/tmp/wt',
      discardReviewed: true,
      land: true,
      repoRoot: REPO_ROOT,
    }),
    'reviewed discard cannot be combined with worktree landing or retained-file reconciliation',
  )

  assert.equal(
    validateSweepConfig({
      candidatePath: '/tmp/wt',
      discardReviewed: true,
      reconcileRetainedPaths: ['notes/keep.txt'],
      repoRoot: REPO_ROOT,
    }),
    'reviewed discard cannot be combined with worktree landing or retained-file reconciliation',
  )

  assert.equal(
    validateSweepConfig({
      candidatePath: '/tmp/wt',
      discardReviewed: true,
      repoRoot: REPO_ROOT,
    }),
    undefined,
  )
})

test('parseWorktreeSweepArgs parses valid options, defaults, --json, --, and repeatable retained files', () => {
  const defaults = parseWorktreeSweepArgs([])
  assert.deepEqual(
    {
      budgetMs: defaults.budgetMs,
      candidatePath: defaults.candidatePath,
      fix: defaults.fix,
      land: defaults.land,
      reconcileRetainedPaths: defaults.reconcileRetainedPaths,
      repoRoot: defaults.repoRoot,
      staleDays: defaults.staleDays,
      targetRef: defaults.targetRef,
    },
    {
      budgetMs: undefined,
      candidatePath: undefined,
      fix: false,
      land: false,
      reconcileRetainedPaths: [],
      repoRoot: REPO_ROOT,
      staleDays: 0,
      targetRef: undefined,
    },
  )

  const parsed = parseWorktreeSweepArgs(
    [
      '--json',
      '--fix',
      '--budget-ms',
      '45000',
      '--candidate',
      '/tmp/worktree-a',
      '--target',
      'refs/heads/main',
      '--stale-days',
      '7',
      '--reconcile-retained-file',
      'docs/a.md',
      '--reconcile-retained-file',
      'docs/b.md',
      '--',
    ],
    { land: true },
  )
  assert.deepEqual(
    {
      budgetMs: parsed.budgetMs,
      candidatePath: parsed.candidatePath,
      fix: parsed.fix,
      land: parsed.land,
      reconcileRetainedPaths: parsed.reconcileRetainedPaths,
      repoRoot: parsed.repoRoot,
      staleDays: parsed.staleDays,
      targetRef: parsed.targetRef,
    },
    {
      budgetMs: 45_000,
      candidatePath: '/tmp/worktree-a',
      fix: true,
      land: true,
      reconcileRetainedPaths: ['docs/a.md', 'docs/b.md'],
      repoRoot: REPO_ROOT,
      staleDays: 7,
      targetRef: 'refs/heads/main',
    },
  )
})

test('parseWorktreeSweepArgs rejects duplicate options, invalid candidate, invalid retained files, and invalid budgets', () => {
  assert.throws(
    () => parseWorktreeSweepArgs(['--target', 'a', '--target', 'b']),
    {
      message: 'Duplicate worktree sweep option: --target',
      name: 'TypeError',
    },
  )

  assert.throws(() => parseWorktreeSweepArgs(['--candidate', '   ']), {
    message:
      'Invalid worktree candidate path. Supply one registered worktree path.',
    name: 'TypeError',
  })

  assert.throws(() => parseWorktreeSweepArgs(['--candidate', 'bad\0path']), {
    message:
      'Invalid worktree candidate path. Supply one registered worktree path.',
    name: 'TypeError',
  })

  assert.throws(
    () =>
      parseWorktreeSweepArgs([
        '--candidate',
        '/tmp/wt',
        '--reconcile-retained-file',
        '/abs/file.txt',
      ]),
    {
      message: 'invalid retained-file path: /abs/file.txt',
      name: 'TypeError',
    },
  )

  assert.throws(
    () =>
      parseWorktreeSweepArgs([
        '--candidate',
        '/tmp/wt',
        '--reconcile-retained-file',
        'dup.txt',
        '--reconcile-retained-file',
        'dup.txt',
      ]),
    {
      message: 'duplicate retained-file path: dup.txt',
      name: 'TypeError',
    },
  )

  assert.throws(
    () => parseWorktreeSweepArgs(['--reconcile-retained-file', 'a.txt']),
    {
      message:
        'Retained-file reconciliation requires --candidate with one registered worktree.',
      name: 'TypeError',
    },
  )

  for (const badBudget of ['0', '-5', '1.5', 'not-a-number', '900001']) {
    assert.throws(() => parseWorktreeSweepArgs([`--budget-ms=${badBudget}`]), {
      message:
        'Invalid worktree sweep budget. Supply milliseconds from 1 through 900000.',
      name: 'TypeError',
    })
  }

  assert.throws(() => parseWorktreeSweepArgs(['--stale-days=-2']), {
    message: 'invalid worktree sweep budget or age',
    name: 'TypeError',
  })

  assert.throws(() => parseWorktreeSweepArgs(['--stale-days', 'nan']), {
    message: 'invalid worktree sweep budget or age',
    name: 'TypeError',
  })

  assert.throws(
    () =>
      parseWorktreeSweepArgs(['--fix', '--budget-ms', '35000'], { land: true }),
    {
      message:
        'worktree landing requires more than 35 seconds for verified cleanup',
      name: 'TypeError',
    },
  )
})
