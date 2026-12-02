import assert from 'node:assert/strict'
import test from 'node:test'

import type { HistoryChange } from '../../../../../.vowen/scripts/git/history/group.mts'
import {
  type HistoryPlanInput,
  planRepositoryHistory,
} from '../../../../../.vowen/scripts/git/history/plan.mts'
import type { HistoryReleaseTag } from '../../../../../.vowen/scripts/git/history/release-boundary.mts'

function makeCommit(
  sha: string,
  parents: readonly string[],
  overrides: Partial<HistoryChange> = {},
): HistoryChange {
  return {
    sha,
    parents,
    tree: `tree-${sha}`,
    author: 'Alice <alice@example.com>',
    message: `feat(core): ${sha}\n`,
    files: ['src/core.ts'],
    ...overrides,
  }
}

function makeTag(ref: string, commitSha: string): HistoryReleaseTag {
  return {
    ref,
    objectSha: `tag-${ref}`,
    commitSha,
  }
}

function makePlanInput(
  overrides: Partial<HistoryPlanInput> = {},
): HistoryPlanInput {
  return {
    mode: 'consolidate',
    tip: 'c1',
    commits: [makeCommit('c1', [])],
    tags: [],
    shallow: false,
    tagsVerified: true,
    ...overrides,
  }
}

test('planRepositoryHistory refuses shallow history or unverified tags', () => {
  assert.deepEqual(planRepositoryHistory(makePlanInput({ shallow: true })), {
    originalTip: 'c1',
    groups: [],
    stages: [],
    protectedTags: [],
    reason: 'Complete history and verified release tags are required.',
  })
  assert.deepEqual(
    planRepositoryHistory(makePlanInput({ tagsVerified: false })),
    {
      originalTip: 'c1',
      groups: [],
      stages: [],
      protectedTags: [],
      reason: 'Complete history and verified release tags are required.',
    },
  )
})

test('planRepositoryHistory squash rejects missing commits and cycles', () => {
  assert.deepEqual(
    planRepositoryHistory(
      makePlanInput({
        mode: 'squash',
        tip: 'missing',
        commits: [makeCommit('c1', [])],
      }),
    ),
    {
      originalTip: 'missing',
      groups: [],
      stages: [],
      protectedTags: [],
      reason: 'Complete reachable commit history is required.',
    },
  )

  assert.deepEqual(
    planRepositoryHistory(
      makePlanInput({
        mode: 'squash',
        tip: 'c2',
        commits: [makeCommit('c2', ['missing-parent'])],
      }),
    ),
    {
      originalTip: 'c2',
      groups: [],
      stages: [],
      protectedTags: [],
      reason: 'Complete reachable commit history is required.',
    },
  )

  assert.deepEqual(
    planRepositoryHistory(
      makePlanInput({
        mode: 'squash',
        tip: 'c2',
        commits: [makeCommit('c1', ['c2']), makeCommit('c2', ['c1'])],
      }),
    ),
    {
      originalTip: 'c2',
      groups: [],
      stages: [],
      protectedTags: [],
      reason: 'Complete reachable commit history is required.',
    },
  )
})

test('planRepositoryHistory squash skips single-commit history while keeping protected tags', () => {
  const tag = makeTag('v1.0.0', 'c1')
  const unrelatedTag = makeTag('v0.0.1', 'other')
  assert.deepEqual(
    planRepositoryHistory(
      makePlanInput({
        mode: 'squash',
        tip: 'c1',
        commits: [makeCommit('c1', []), makeCommit('other', [])],
        tags: [tag, unrelatedTag],
      }),
    ),
    {
      originalTip: 'c1',
      groups: [],
      stages: [],
      protectedTags: [tag],
      reason: 'History has fewer than two reachable commits.',
    },
  )
})

test('planRepositoryHistory squash traverses diamond DAGs and preserves reachable tags', () => {
  const c1 = makeCommit('c1', [], { message: '  init  ' })
  const c2 = makeCommit('c2', ['c1'], { message: 'left\n' })
  const c3 = makeCommit('c3', ['c1'], { message: 'right\n' })
  const c4 = makeCommit('c4', ['c2', 'c3'], { message: 'merge\n' })
  const tag = makeTag('v1.0.0', 'c2')
  const unreachableTag = makeTag('v2.0.0', 'orphan')

  const plan = planRepositoryHistory(
    makePlanInput({
      mode: 'squash',
      tip: 'c4',
      commits: [c1, c2, c3, c4, makeCommit('orphan', [])],
      tags: [tag, unreachableTag],
    }),
  )

  assert.equal(plan.originalTip, 'c4')
  assert.deepEqual(plan.stages, [])
  assert.deepEqual(plan.protectedTags, [tag])
  assert.equal(plan.groups.length, 1)
  assert.deepEqual(
    plan.groups[0]!.commits.map(commit => commit.sha),
    ['c1', 'c2', 'c3', 'c4'],
  )
  assert.equal(plan.groups[0]!.tree, 'tree-c4')
  assert.equal(plan.groups[0]!.message, 'init\n\nleft\n\nright\n\nmerge')
})

test('planRepositoryHistory consolidate returns unchanged when release boundary is missing or stage size is invalid', () => {
  assert.deepEqual(
    planRepositoryHistory(
      makePlanInput({
        mode: 'consolidate',
        tip: 'c1',
        commits: [makeCommit('c1', [])],
        tags: [],
      }),
    ),
    {
      originalTip: 'c1',
      groups: [],
      stages: [],
      protectedTags: [],
      reason: 'No published release anchor is reachable from tip.',
    },
  )

  const tag = makeTag('v1.0.0', 'c1')
  for (const maxStageCommits of [1, 2.5]) {
    assert.deepEqual(
      planRepositoryHistory(
        makePlanInput({
          mode: 'consolidate',
          tip: 'c2',
          commits: [makeCommit('c1', []), makeCommit('c2', ['c1'])],
          tags: [tag],
          maxStageCommits,
        }),
      ),
      {
        originalTip: 'c2',
        groups: [],
        stages: [],
        protectedTags: [tag],
        reason: 'Stage size must be an integer of at least two commits.',
      },
    )
  }
})

test('planRepositoryHistory consolidate handles empty suffix and non-combinable suffix', () => {
  const tag = makeTag('v1.0.0', 'c1')
  assert.deepEqual(
    planRepositoryHistory(
      makePlanInput({
        mode: 'consolidate',
        tip: 'c1',
        commits: [makeCommit('c1', [])],
        tags: [tag],
      }),
    ),
    {
      originalTip: 'c1',
      base: 'c1',
      groups: [],
      stages: [],
      protectedTags: [tag],
      reason: 'No eligible adjacent changes can be combined.',
    },
  )

  const c2 = makeCommit('c2', ['c1'], { files: ['src/a.ts'] })
  const c3 = makeCommit('c3', ['c2'], { files: ['src/b.ts'] })
  assert.deepEqual(
    planRepositoryHistory(
      makePlanInput({
        mode: 'consolidate',
        tip: 'c3',
        commits: [makeCommit('c1', []), c2, c3],
        tags: [tag],
      }),
    ),
    {
      originalTip: 'c3',
      base: 'c3',
      groups: [],
      stages: [],
      protectedTags: [tag],
      reason: 'No eligible adjacent changes can be combined.',
    },
  )
})

test('planRepositoryHistory consolidate chunks segments by maxStageCommits and splits on merge anchors', () => {
  const c1 = makeCommit('c1', [])
  const c2 = makeCommit('c2', ['c1'])
  const c3 = makeCommit('c3', ['c2'])
  const c4 = makeCommit('c4', ['c3'])
  const side = makeCommit('side', ['c1'])
  const m1 = makeCommit('m1', ['c4', 'side'])
  const c5 = makeCommit('c5', ['m1'])
  const c6 = makeCommit('c6', ['c5'])
  const m2 = makeCommit('m2', ['c6', 'side'])
  const c7 = makeCommit('c7', ['m2'])
  const c8 = makeCommit('c8', ['c7'])
  const tag = makeTag('v1.0.0', 'c1')

  const plan = planRepositoryHistory(
    makePlanInput({
      mode: 'consolidate',
      tip: 'c8',
      commits: [c1, c2, c3, c4, side, m1, c5, c6, m2, c7, c8],
      tags: [tag],
      maxStageCommits: 2,
    }),
  )

  assert.equal(plan.originalTip, 'c8')
  assert.equal(plan.base, 'm2')
  assert.deepEqual(plan.protectedTags, [tag])
  assert.equal(plan.reason, undefined)
  assert.equal(plan.stages.length, 3)

  assert.equal(plan.stages[0]!.base, 'c1')
  assert.equal(plan.stages[0]!.tip, 'c3')
  assert.deepEqual(
    plan.stages[0]!.commits.map(commit => commit.sha),
    ['c2', 'c3'],
  )
  assert.equal(plan.stages[0]!.groups.length, 1)

  assert.equal(plan.stages[1]!.base, 'm1')
  assert.equal(plan.stages[1]!.tip, 'c6')
  assert.deepEqual(
    plan.stages[1]!.commits.map(commit => commit.sha),
    ['c5', 'c6'],
  )

  assert.equal(plan.stages[2]!.base, 'm2')
  assert.equal(plan.stages[2]!.tip, 'c8')
  assert.deepEqual(
    plan.stages[2]!.commits.map(commit => commit.sha),
    ['c7', 'c8'],
  )
  assert.equal(plan.groups.length, 3)
})

test('planRepositoryHistory consolidate sets base to boundary when suffix has no merge commits and handles leading merge', () => {
  const c1 = makeCommit('c1', [])
  const side = makeCommit('side', ['c1'])
  const m1 = makeCommit('m1', ['c1', 'side'])
  const c2 = makeCommit('c2', ['m1'])
  const c3 = makeCommit('c3', ['c2'])
  const tag = makeTag('v1.0.0', 'c1')

  const planWithLeadingMerge = planRepositoryHistory(
    makePlanInput({
      mode: 'consolidate',
      tip: 'c3',
      commits: [c1, side, m1, c2, c3],
      tags: [tag],
    }),
  )
  assert.equal(planWithLeadingMerge.base, 'm1')
  assert.equal(planWithLeadingMerge.stages.length, 1)
  assert.equal(planWithLeadingMerge.stages[0]!.base, 'm1')

  const c1b = makeCommit('c1', [])
  const c2b = makeCommit('c2', ['c1'])
  const c3b = makeCommit('c3', ['c2'])
  const planWithoutMerge = planRepositoryHistory(
    makePlanInput({
      mode: 'consolidate',
      tip: 'c3',
      commits: [c1b, c2b, c3b],
      tags: [tag],
    }),
  )
  assert.equal(planWithoutMerge.base, 'c1')
  assert.equal(planWithoutMerge.stages.length, 1)
  assert.equal(planWithoutMerge.stages[0]!.base, 'c1')
})
