import assert from 'node:assert/strict'
import test from 'node:test'

import { decideNightlyRelease } from '../../../../../.vowen/scripts/release/nightly/decision.mts'

const TREE_A = 'a'.repeat(40)
const TREE_B = 'b'.repeat(40)

test('decideNightlyRelease starts at sequence 1 when no previous nightly exists', () => {
  const decision = decideNightlyRelease({
    currentTreeSha: TREE_A,
    date: '20261129',
    targetVersion: '1.2.3',
  })

  assert.deepEqual(decision, {
    reason: 'Current tree changed since the previous published nightly.',
    version: '1.2.3-nightly.20261129.1',
  })
})

test('decideNightlyRelease skips when current tree matches previous nightly', () => {
  const decision = decideNightlyRelease({
    currentTreeSha: TREE_A,
    date: '20261129',
    previous: {
      publishedTreeSha: TREE_A,
      version: '1.2.3-nightly.20261128.4',
    },
    targetVersion: '1.2.3',
  })

  assert.deepEqual(decision, {
    reason: 'Current tree matches the previous published nightly.',
  })
})

test('decideNightlyRelease increments sequence on same UTC date', () => {
  const decision = decideNightlyRelease({
    currentTreeSha: TREE_B,
    date: '20261129',
    previous: {
      publishedTreeSha: TREE_A,
      version: '1.2.3-nightly.20261129.2',
    },
    targetVersion: '1.2.3',
  })

  assert.deepEqual(decision, {
    reason: 'Current tree changed since the previous published nightly.',
    version: '1.2.3-nightly.20261129.3',
  })
})

test('decideNightlyRelease resets sequence to 1 on a newer UTC date', () => {
  const decision = decideNightlyRelease({
    currentTreeSha: TREE_B,
    date: '20261129',
    previous: {
      publishedTreeSha: TREE_A,
      version: '1.2.3-nightly.20261128.7',
    },
    targetVersion: '1.2.3',
  })

  assert.deepEqual(decision, {
    reason: 'Current tree changed since the previous published nightly.',
    version: '1.2.3-nightly.20261129.1',
  })
})

test('decideNightlyRelease rejects invalid inputs and backward dates or sequence overflow', () => {
  assert.throws(
    () =>
      decideNightlyRelease({
        currentTreeSha: TREE_A,
        date: '20261129',
        targetVersion: '1.2.3-alpha.1',
      }),
    /Invalid nightly target\./,
  )

  assert.throws(
    () =>
      decideNightlyRelease({
        currentTreeSha: TREE_A,
        date: '2026-11-29',
        targetVersion: '1.2.3',
      }),
    /Invalid nightly date\./,
  )

  assert.throws(
    () =>
      decideNightlyRelease({
        currentTreeSha: 'not-a-sha',
        date: '20261129',
        targetVersion: '1.2.3',
      }),
    /Invalid source tree\./,
  )

  assert.throws(
    () =>
      decideNightlyRelease({
        currentTreeSha: TREE_A,
        date: '20261129',
        previous: {
          publishedTreeSha: 'short',
          version: '1.2.3-nightly.20261128.1',
        },
        targetVersion: '1.2.3',
      }),
    /Invalid previous nightly source tree\./,
  )

  assert.throws(
    () =>
      decideNightlyRelease({
        currentTreeSha: TREE_B,
        date: '20261129',
        previous: {
          publishedTreeSha: TREE_A,
          version: '1.2.4-nightly.20261128.1',
        },
        targetVersion: '1.2.3',
      }),
    /select the previous nightly for this target\./,
  )

  assert.throws(
    () =>
      decideNightlyRelease({
        currentTreeSha: TREE_B,
        date: '20261129',
        previous: {
          publishedTreeSha: TREE_A,
          version: '1.2.3-nightly.bad',
        },
        targetVersion: '1.2.3',
      }),
    /repair the release metadata before publishing\./,
  )

  assert.throws(
    () =>
      decideNightlyRelease({
        currentTreeSha: TREE_B,
        date: '20261128',
        previous: {
          publishedTreeSha: TREE_A,
          version: '1.2.3-nightly.20261129.1',
        },
        targetVersion: '1.2.3',
      }),
    /Nightly date moved backward\./,
  )

  assert.throws(
    () =>
      decideNightlyRelease({
        currentTreeSha: TREE_B,
        date: '20261129',
        previous: {
          publishedTreeSha: TREE_A,
          version: `1.2.3-nightly.20261129.${Number.MAX_SAFE_INTEGER}`,
        },
        targetVersion: '1.2.3',
      }),
    /Nightly sequence overflow\./,
  )
})
