import assert from 'node:assert/strict'
import test from 'node:test'

import {
  PUBLISH_STAGE_ORDER,
  RELEASE_STAGE_ORDER,
  RUN_STAGE_ORDER,
  STAGE_DESCRIPTIONS,
  STATUS_STAGE_ORDER,
  TREE_STAGES,
  isReceiptCurrent,
  planRun,
  restampTreeReceipts,
  stageKeyKind,
} from '../../../../../.vowen/scripts/release/pipeline/stages.mts'
import type { StageId } from '../../../../../.vowen/scripts/release/pipeline/stages.mts'
import type {
  PipelineState,
  StageReceipt,
} from '../../../../../.vowen/scripts/release/pipeline/state.mts'

function makeReceipt(overrides: Partial<StageReceipt> = {}): StageReceipt {
  return {
    at: '2026-11-29T00:00:00.000Z',
    detail: 'passed',
    dryRun: false,
    key: 'a'.repeat(40),
    status: 'passed',
    ...overrides,
  }
}

function makeState(overrides: Partial<PipelineState> = {}): PipelineState {
  return {
    packageName: 'vowen',
    stages: {},
    startedAt: '2026-11-29T00:00:00.000Z',
    version: 1,
    ...overrides,
  }
}

test('stage order constants and STAGE_DESCRIPTIONS cover every stage', () => {
  assert.deepEqual(RELEASE_STAGE_ORDER, [
    'preflight',
    'exports',
    'files',
    'ci',
    'bump-stop',
    'bump',
  ])
  assert.deepEqual(PUBLISH_STAGE_ORDER, ['stage-publish', 'verify'])
  assert.deepEqual(RUN_STAGE_ORDER, [
    'preflight',
    'exports',
    'files',
    'ci',
    'bump-stop',
    'bump',
    'cover',
    'stage-publish',
    'verify',
    'release',
  ])
  assert.deepEqual(STATUS_STAGE_ORDER, [
    'preflight',
    'exports',
    'files',
    'ci',
    'bump-stop',
    'bump',
    'cover',
    'stage-publish',
    'verify',
    'approve',
    'release',
  ])
  assert.deepEqual(TREE_STAGES, [
    'preflight',
    'cover',
    'exports',
    'files',
    'ci',
  ])

  for (const stage of STATUS_STAGE_ORDER) {
    assert.equal(typeof STAGE_DESCRIPTIONS[stage], 'string')
    assert.ok(STAGE_DESCRIPTIONS[stage].length > 0)
  }
})

test('stageKeyKind distinguishes tree stages from version stages', () => {
  const treeStages: StageId[] = ['preflight', 'cover', 'exports', 'files', 'ci']
  const versionStages: StageId[] = [
    'bump-stop',
    'bump',
    'stage-publish',
    'verify',
    'approve',
    'release',
  ]

  for (const stage of treeStages) {
    assert.equal(stageKeyKind(stage), 'tree')
  }
  for (const stage of versionStages) {
    assert.equal(stageKeyKind(stage), 'version')
  }
})

test('isReceiptCurrent validates presence, dryRun, status, and currency keys', () => {
  const headSha = 'a'.repeat(40)
  const otherSha = 'b'.repeat(40)

  assert.equal(
    isReceiptCurrent(undefined, {
      headSha,
      stage: 'preflight',
      targetVersion: '1.2.3',
    }),
    false,
  )
  assert.equal(
    isReceiptCurrent(makeReceipt({ dryRun: true, key: headSha }), {
      headSha,
      stage: 'preflight',
      targetVersion: '1.2.3',
    }),
    false,
  )
  assert.equal(
    isReceiptCurrent(makeReceipt({ key: headSha, status: 'blocked' }), {
      headSha,
      stage: 'preflight',
      targetVersion: '1.2.3',
    }),
    false,
  )
  assert.equal(
    isReceiptCurrent(makeReceipt({ key: headSha, status: 'failed' }), {
      headSha,
      stage: 'preflight',
      targetVersion: '1.2.3',
    }),
    false,
  )
  assert.equal(
    isReceiptCurrent(makeReceipt({ key: headSha, status: 'deferred' }), {
      headSha,
      stage: 'ci',
      targetVersion: '1.2.3',
    }),
    false,
  )
  assert.equal(
    isReceiptCurrent(makeReceipt({ key: headSha, status: 'deferred' }), {
      headSha,
      stage: 'cover',
      targetVersion: '1.2.3',
    }),
    true,
  )

  // Tree stage currency keys on headSha.
  assert.equal(
    isReceiptCurrent(makeReceipt({ key: headSha }), {
      headSha,
      stage: 'exports',
      targetVersion: undefined,
    }),
    true,
  )
  assert.equal(
    isReceiptCurrent(makeReceipt({ key: otherSha }), {
      headSha,
      stage: 'exports',
      targetVersion: undefined,
    }),
    false,
  )

  // Version stages require targetVersion and matching key.
  assert.equal(
    isReceiptCurrent(makeReceipt({ key: '1.2.3' }), {
      headSha,
      stage: 'stage-publish',
      targetVersion: undefined,
    }),
    false,
  )
  assert.equal(
    isReceiptCurrent(makeReceipt({ key: '1.2.2' }), {
      headSha,
      stage: 'stage-publish',
      targetVersion: '1.2.3',
    }),
    false,
  )
  assert.equal(
    isReceiptCurrent(makeReceipt({ key: '1.2.3' }), {
      headSha,
      stage: 'stage-publish',
      targetVersion: '1.2.3',
    }),
    true,
  )

  // Bump additionally binds exact post-bump headSha.
  assert.equal(
    isReceiptCurrent(makeReceipt({ headSha, key: '1.2.3' }), {
      headSha,
      stage: 'bump',
      targetVersion: '1.2.3',
    }),
    true,
  )
  assert.equal(
    isReceiptCurrent(makeReceipt({ headSha: otherSha, key: '1.2.3' }), {
      headSha,
      stage: 'bump',
      targetVersion: '1.2.3',
    }),
    false,
  )
})

test('planRun stops at bump-stop when targetVersion is undefined', () => {
  const headSha = 'a'.repeat(40)
  const state = makeState({
    stages: {
      preflight: makeReceipt({ key: headSha }),
      exports: makeReceipt({ key: 'old-sha' }),
    },
  })

  const plan = planRun(state, { headSha })
  assert.deepEqual(plan, {
    awaitingVersion: true,
    satisfied: ['preflight'],
    toRun: ['exports', 'files', 'ci'],
  })
})

test('planRun skips bump-stop when targetVersion is set and supports bump supersession', () => {
  const preBumpSha = 'a'.repeat(40)
  const bumpSha = 'b'.repeat(40)

  const stateWithBump = makeState({
    stages: {
      preflight: makeReceipt({ key: preBumpSha }),
      exports: makeReceipt({ key: preBumpSha }),
      files: makeReceipt({ key: preBumpSha }),
      ci: makeReceipt({ key: preBumpSha }),
      bump: makeReceipt({ headSha: bumpSha, key: '2.0.0' }),
    },
    targetVersion: '2.0.0',
  })

  const releasePlan = planRun(stateWithBump, { headSha: bumpSha })
  assert.deepEqual(releasePlan, {
    awaitingVersion: false,
    satisfied: ['preflight', 'exports', 'files', 'ci', 'bump'],
    toRun: [],
  })

  // Without a matching bump receipt, remaining stages are scheduled in order.
  const staleBumpPlan = planRun(stateWithBump, { headSha: 'c'.repeat(40) })
  assert.deepEqual(staleBumpPlan, {
    awaitingVersion: false,
    satisfied: [],
    toRun: ['preflight', 'exports', 'files', 'ci', 'bump'],
  })

  // Custom stageOrder (PUBLISH_STAGE_ORDER) skips satisfied and runs remaining.
  const publishState = makeState({
    stages: {
      'stage-publish': makeReceipt({ key: '2.0.0' }),
    },
    targetVersion: '2.0.0',
  })
  const publishPlan = planRun(publishState, {
    headSha: bumpSha,
    stageOrder: PUBLISH_STAGE_ORDER,
  })
  assert.deepEqual(publishPlan, {
    awaitingVersion: false,
    satisfied: ['stage-publish'],
    toRun: ['verify'],
  })
})

test('restampTreeReceipts re-keys non-failed, non-dry-run tree receipts only', () => {
  const oldSha = 'a'.repeat(40)
  const newSha = 'b'.repeat(40)
  const state = makeState({
    stages: {
      preflight: makeReceipt({ key: oldSha, status: 'passed' }),
      cover: makeReceipt({ key: oldSha, status: 'deferred' }),
      exports: makeReceipt({ dryRun: true, key: oldSha, status: 'passed' }),
      files: makeReceipt({ key: oldSha, status: 'failed' }),
      bump: makeReceipt({ headSha: oldSha, key: '1.0.0', status: 'passed' }),
    },
  })

  const updated = restampTreeReceipts(state, newSha)

  assert.notEqual(updated, state)
  assert.equal(updated.stages.preflight?.key, newSha)
  assert.equal(updated.stages.cover?.key, newSha)
  assert.equal(updated.stages.exports?.key, oldSha)
  assert.equal(updated.stages.files?.key, oldSha)
  assert.equal(updated.stages.ci, undefined)
  assert.equal(updated.stages.bump?.key, '1.0.0')
  assert.equal(state.stages.preflight?.key, oldSha)
})
