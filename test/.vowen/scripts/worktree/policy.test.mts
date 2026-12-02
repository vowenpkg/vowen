import assert from 'node:assert/strict'
import test from 'node:test'

import {
  describeKeep,
  verdictFor,
} from '../../../../.vowen/scripts/worktree/policy.mts'
import type {
  KeepReason,
  WorktreeEntry,
} from '../../../../.vowen/scripts/worktree/policy.mts'

const MS_PER_DAY = 86_400_000

function makeEntry(overrides: Partial<WorktreeEntry> = {}): WorktreeEntry {
  return {
    branch: 'feat/test',
    head: '1111111111111111111111111111111111111111',
    locked: false,
    path: '/tmp/worktree-test',
    prunable: false,
    ...overrides,
  }
}

test('verdictFor prioritizes primary, locked, prunable, unverified, dirty, unmerged, and too-fresh', () => {
  const lockedPrunableEntry = makeEntry({ locked: true, prunable: true })
  assert.deepEqual(
    verdictFor({
      ageMs: 0,
      entry: lockedPrunableEntry,
      isDirty: true,
      isMerged: false,
      isPrimary: true,
      staleDays: 7,
      statusVerified: false,
    }),
    { entry: lockedPrunableEntry, keep: 'primary' },
  )

  assert.deepEqual(
    verdictFor({
      ageMs: 0,
      entry: lockedPrunableEntry,
      isDirty: true,
      isMerged: false,
      isPrimary: false,
      staleDays: 7,
      statusVerified: false,
    }),
    { entry: lockedPrunableEntry, keep: 'locked' },
  )

  const prunableEntry = makeEntry({ prunable: true })
  assert.deepEqual(
    verdictFor({
      ageMs: 0,
      entry: prunableEntry,
      isDirty: true,
      isMerged: false,
      isPrimary: false,
      staleDays: 7,
      statusVerified: false,
    }),
    { entry: prunableEntry, keep: 'prunable' },
  )

  const entry = makeEntry()
  assert.deepEqual(
    verdictFor({
      ageMs: 0,
      entry,
      isDirty: true,
      isMerged: false,
      isPrimary: false,
      staleDays: 7,
      statusVerified: false,
    }),
    { entry, keep: 'unverified' },
  )

  assert.deepEqual(
    verdictFor({
      ageMs: 0,
      entry,
      isDirty: true,
      isMerged: false,
      isPrimary: false,
      staleDays: 7,
      statusVerified: true,
    }),
    { entry, keep: 'dirty' },
  )

  assert.deepEqual(
    verdictFor({
      ageMs: 0,
      entry,
      isDirty: false,
      isMerged: false,
      isPrimary: false,
      staleDays: 7,
    }),
    { entry, keep: 'unmerged' },
  )
})

test('verdictFor checks finite age and staleDays threshold', () => {
  const entry = makeEntry()

  for (const ageMs of [
    Number.NaN,
    Number.POSITIVE_INFINITY,
    7 * MS_PER_DAY - 1,
  ]) {
    assert.deepEqual(
      verdictFor({
        ageMs,
        entry,
        isDirty: false,
        isMerged: true,
        isPrimary: false,
        staleDays: 7,
      }),
      { entry, keep: 'too-fresh' },
    )
  }

  assert.deepEqual(
    verdictFor({
      ageMs: 7 * MS_PER_DAY,
      entry,
      isDirty: false,
      isMerged: true,
      isPrimary: false,
      staleDays: 7,
    }),
    { entry },
  )
})

test('describeKeep returns human-readable descriptions for every keep reason', () => {
  const reasons: readonly KeepReason[] = [
    'active',
    'current',
    'dependency-linked',
    'dirty',
    'ignored-content',
    'locked',
    'primary',
    'prunable',
    'recently-edited',
    'target',
    'too-fresh',
    'unmerged',
    'unverified',
  ]

  for (const reason of reasons) {
    const description = describeKeep(reason)
    assert.equal(typeof description, 'string')
    assert.ok(description.length > 0)
  }
})
