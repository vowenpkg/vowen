import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DAYS_DEFAULT,
  KEEP_DEFAULT,
  applyRetention,
} from '../../../../../.vowen/scripts/backup/branches/policy.mts'
import type { BackupRef } from '../../../../../.vowen/scripts/backup/branches/policy.mts'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW_MS = Date.UTC(2026, 7, 15, 12, 0, 0)

test('exports expected default retention constants', () => {
  assert.equal(KEEP_DEFAULT, 3)
  assert.equal(DAYS_DEFAULT, 14)
})

test('applyRetention handles empty input', () => {
  assert.deepEqual(applyRetention([], { nowMs: NOW_MS }), [])
})

test('applyRetention uses defaults, sorts newest first with deterministic name tie-breaking, and marks reasons', () => {
  const refs: BackupRef[] = [
    { name: 'backup-old-1', committedAtMs: NOW_MS - 20 * DAY_MS },
    { name: 'backup-young-4th', committedAtMs: NOW_MS - 5 * DAY_MS },
    { name: 'backup-tie-b', committedAtMs: NOW_MS - 2 * DAY_MS },
    { name: 'backup-tie-a', committedAtMs: NOW_MS - 2 * DAY_MS },
    { name: 'backup-newest', committedAtMs: NOW_MS - 1 * DAY_MS },
    // Exactly at cutoff (14 days old): NOT strictly greater than cutoffMs -> prunable
    { name: 'backup-at-cutoff', committedAtMs: NOW_MS - 14 * DAY_MS },
  ]
  const snapshot = [...refs]
  const verdicts = applyRetention(refs, { nowMs: NOW_MS })

  // Input is not mutated
  assert.deepEqual(refs, snapshot)

  assert.deepEqual(verdicts, [
    {
      keptBecause: 'within the newest 3',
      prunable: false,
      ref: { name: 'backup-newest', committedAtMs: NOW_MS - 1 * DAY_MS },
    },
    {
      keptBecause: 'within the newest 3',
      prunable: false,
      ref: { name: 'backup-tie-a', committedAtMs: NOW_MS - 2 * DAY_MS },
    },
    {
      keptBecause: 'within the newest 3',
      prunable: false,
      ref: { name: 'backup-tie-b', committedAtMs: NOW_MS - 2 * DAY_MS },
    },
    {
      keptBecause: 'younger than 14 days',
      prunable: false,
      ref: { name: 'backup-young-4th', committedAtMs: NOW_MS - 5 * DAY_MS },
    },
    {
      prunable: true,
      ref: { name: 'backup-at-cutoff', committedAtMs: NOW_MS - 14 * DAY_MS },
    },
    {
      prunable: true,
      ref: { name: 'backup-old-1', committedAtMs: NOW_MS - 20 * DAY_MS },
    },
  ])
})

test('applyRetention respects explicit keep and days including zero values', () => {
  const refs: BackupRef[] = [
    { name: 'backup-a', committedAtMs: NOW_MS - 1 },
    { name: 'backup-b', committedAtMs: NOW_MS },
  ]

  // keep: 0, days: 0 -> committedAtMs === cutoffMs (NOW_MS) is prunable, older is prunable
  const zeroBoth = applyRetention(refs, { days: 0, keep: 0, nowMs: NOW_MS })
  assert.deepEqual(zeroBoth, [
    { prunable: true, ref: { name: 'backup-b', committedAtMs: NOW_MS } },
    { prunable: true, ref: { name: 'backup-a', committedAtMs: NOW_MS - 1 } },
  ])

  // keep: 1, days: 1 -> 1 kept by count, 1 kept by age
  const custom = applyRetention(refs, { days: 1, keep: 1, nowMs: NOW_MS })
  assert.deepEqual(custom, [
    {
      keptBecause: 'within the newest 1',
      prunable: false,
      ref: { name: 'backup-b', committedAtMs: NOW_MS },
    },
    {
      keptBecause: 'younger than 1 days',
      prunable: false,
      ref: { name: 'backup-a', committedAtMs: NOW_MS - 1 },
    },
  ])
})
