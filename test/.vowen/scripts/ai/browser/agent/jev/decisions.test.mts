import assert from 'node:assert/strict'
import test from 'node:test'

import { browserJevActionSpace } from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/action-space.mts'
import type { BrowserJevActionSpace } from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/action-space.mts'
import { decideBrowserJevAction } from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/decisions.mts'
import { DEFAULT_BROWSER_JEV_POLICY } from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/policy.mts'
import type { BrowserJevJudgmentQuestions } from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/questions.mts'
import type {
  BrowserJevNode,
  BrowserJevObservation,
  BrowserJevOperation,
  BrowserJevPolicy,
} from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/types.mts'
import type {
  ChoiceAnswer,
  JudgmentAnswers,
  JudgmentReceipt,
  JudgmentResult,
} from '../../../../../../../.vowen/scripts/ai/typed-judgment/types.mts'

const RECEIPT: JudgmentReceipt = {
  costStatus: 'unavailable',
  model: 'test-model',
  usage: { inputTokens: 10, outputTokens: 5 },
  usageStatus: 'provider-reported',
}

const POLICY: BrowserJevPolicy = {
  ...DEFAULT_BROWSER_JEV_POLICY,
  mode: 'advisory',
}

function makeNode(overrides: Partial<BrowserJevNode> = {}): BrowserJevNode {
  return {
    enabled: true,
    frameId: 'frame_main',
    geometry: { height: 24, width: 100, x: 0, y: 0 },
    id: 'btn_1',
    name: 'Save',
    occluded: false,
    options: [],
    role: 'button',
    scrollable: false,
    ...overrides,
  }
}

function makeObservation(
  nodes: readonly BrowserJevNode[],
): BrowserJevObservation {
  return {
    activeTaskTab: true,
    capabilities: {
      frames: true,
      keyboardWidgets: true,
      nestedScrolling: false,
      popups: false,
      shadowRoots: false,
      uploads: false,
    },
    capturedAtMs: 1000,
    documentId: 'doc_1',
    durationMs: 25,
    excludedNodes: 0,
    freshnessToken: 'fresh_1',
    nodes,
    sessionId: 'sess_1',
    sessionRevision: 1,
    surface: 'page',
    unsupported: [],
  }
}

function makeSuccess(
  answers: Record<string, unknown>,
): JudgmentResult<BrowserJevJudgmentQuestions> {
  return {
    answers: answers as JudgmentAnswers<BrowserJevJudgmentQuestions>,
    ok: true,
    receipt: RECEIPT,
  }
}

test('decideBrowserJevAction maps provider failures to unavailable', () => {
  const space = browserJevActionSpace(makeObservation([]))
  for (const status of [
    'cooldown',
    'disabled',
    'refused',
    'unavailable',
    'unconfigured',
  ] as const) {
    const selection = decideBrowserJevAction(
      { code: 'provider_unavailable', ok: false, status },
      space,
      POLICY,
    )
    assert.deepEqual(selection, {
      confidence: 0,
      distribution: {},
      margin: 0,
      reason: `provider-${status}`,
      status: 'unavailable',
    })
  }
})

test('decideBrowserJevAction flags invalid operation answers and unknown operations as manual-review', () => {
  const space = browserJevActionSpace(makeObservation([])) // ['WAIT', 'DONE', 'BLOCKED']

  const invalidOperationAnswers: Array<Record<string, unknown>> = [
    {},
    { operation: { probability: 0.9, type: 'noul' } },
    {
      operation: {
        choice: 'operation_0',
        confidence: Number.NaN,
        probabilities: {
          operation_0: 0.9,
          operation_1: 0.05,
          operation_2: 0.05,
        },
        type: 'choice',
      },
    },
    {
      operation: {
        choice: 'operation_0',
        confidence: 1.2,
        probabilities: {
          operation_0: 0.9,
          operation_1: 0.05,
          operation_2: 0.05,
        },
        type: 'choice',
      },
    },
    {
      operation: {
        choice: 'operation_99',
        confidence: 0.9,
        probabilities: {
          operation_0: 0.9,
          operation_1: 0.05,
          operation_2: 0.05,
        },
        type: 'choice',
      },
    },
    {
      operation: {
        choice: 'operation_0',
        confidence: 0.9,
        probabilities: { operation_0: 0.9, operation_1: 0.1 },
        type: 'choice',
      },
    },
    {
      operation: {
        choice: 'operation_0',
        confidence: 0.9,
        probabilities: { operation_0: 0.9, operation_1: 0.05, wrong_key: 0.05 },
        type: 'choice',
      },
    },
    {
      operation: {
        choice: 'operation_0',
        confidence: 0.9,
        probabilities: {
          operation_0: 0.9,
          operation_1: -0.1,
          operation_2: 0.2,
        },
        type: 'choice',
      },
    },
    {
      operation: {
        choice: 'operation_0',
        confidence: 0.9,
        probabilities: { operation_0: 0.5, operation_1: 0.2, operation_2: 0.2 },
        type: 'choice',
      },
    },
    {
      operation: {
        choice: 'operation_1',
        confidence: 0.9,
        probabilities: {
          operation_0: 0.8,
          operation_1: 0.15,
          operation_2: 0.05,
        },
        type: 'choice',
      },
    },
  ]

  for (const answers of invalidOperationAnswers) {
    const selection = decideBrowserJevAction(
      makeSuccess(answers),
      space,
      POLICY,
    )
    assert.equal(selection.status, 'manual-review')
    assert.equal(selection.reason, 'invalid-operation-answer')
  }

  const undefinedOpSpace: BrowserJevActionSpace = {
    operations: [undefined as unknown as BrowserJevOperation, 'DONE'],
    targets: {},
  }
  const missingChoiceSlot = decideBrowserJevAction(
    makeSuccess({
      operation: {
        choice: 'operation_0',
        confidence: 0.95,
        probabilities: { operation_0: 0.95, operation_1: 0.05 },
        type: 'choice',
      },
    }),
    undefinedOpSpace,
    POLICY,
  )
  assert.equal(missingChoiceSlot.status, 'manual-review')
  assert.equal(missingChoiceSlot.reason, 'invalid-operation-answer')

  const unknownOpSpace: BrowserJevActionSpace = {
    operations: ['HOVER' as unknown as BrowserJevOperation, 'DONE'],
    targets: {},
  }
  const unknownOp = decideBrowserJevAction(
    makeSuccess({
      operation: {
        choice: 'operation_0',
        confidence: 0.95,
        probabilities: { operation_0: 0.95, operation_1: 0.05 },
        type: 'choice',
      },
    }),
    unknownOpSpace,
    POLICY,
  )
  assert.equal(unknownOp.status, 'manual-review')
  assert.equal(unknownOp.reason, 'unknown-operation')
  assert.deepEqual(unknownOp.distribution, { HOVER: 0.95, DONE: 0.05 })
})

test('decideBrowserJevAction handles uncertain, blocked, single-option, and targetless ready operations', () => {
  const space = browserJevActionSpace(makeObservation([])) // ['WAIT', 'DONE', 'BLOCKED']

  const lowConfidence = decideBrowserJevAction(
    makeSuccess({
      operation: {
        choice: 'operation_0',
        confidence: 0.75,
        probabilities: {
          operation_0: 0.9,
          operation_1: 0.05,
          operation_2: 0.05,
        },
        type: 'choice',
      },
    }),
    space,
    POLICY,
  )
  assert.equal(lowConfidence.status, 'manual-review')
  assert.equal(lowConfidence.reason, 'uncertain-operation')
  assert.equal(lowConfidence.operation, 'WAIT')

  const lowMargin = decideBrowserJevAction(
    makeSuccess({
      operation: {
        choice: 'operation_1',
        confidence: 0.9,
        probabilities: {
          operation_0: 0.4,
          operation_1: 0.55,
          operation_2: 0.05,
        },
        type: 'choice',
      },
    }),
    space,
    POLICY,
  )
  assert.equal(lowMargin.status, 'manual-review')
  assert.equal(lowMargin.reason, 'uncertain-operation')
  assert.equal(lowMargin.operation, 'DONE')

  const blocked = decideBrowserJevAction(
    makeSuccess({
      operation: {
        choice: 'operation_2',
        confidence: 0.95,
        probabilities: {
          operation_0: 0.05,
          operation_1: 0.05,
          operation_2: 0.9,
        },
        type: 'choice',
      },
    }),
    space,
    POLICY,
  )
  assert.equal(blocked.status, 'blocked')
  assert.equal(blocked.reason, 'judgment-blocked')
  assert.equal(blocked.operation, 'BLOCKED')

  const readyWait = decideBrowserJevAction(
    makeSuccess({
      operation: {
        choice: 'operation_0',
        confidence: 0.92,
        probabilities: {
          operation_0: 0.85,
          operation_1: 0.1,
          operation_2: 0.05,
        },
        type: 'choice',
      },
    }),
    space,
    POLICY,
  )
  assert.equal(readyWait.status, 'advice')
  assert.equal(readyWait.reason, 'manual-action-ready')
  assert.equal(readyWait.operation, 'WAIT')
  assert.equal(readyWait.targetId, undefined)

  const singleOpSpace: BrowserJevActionSpace = {
    operations: ['DONE'],
    targets: {},
  }
  const singleOp = decideBrowserJevAction(
    makeSuccess({
      operation: {
        choice: 'operation_0',
        confidence: 0.95,
        probabilities: { operation_0: 1 },
        type: 'choice',
      },
    }),
    singleOpSpace,
    POLICY,
  )
  assert.equal(singleOp.status, 'advice')
  assert.equal(singleOp.margin, 1)
  assert.equal(singleOp.operation, 'DONE')
})

test('decideBrowserJevAction auto-selects single targets and validates multi-target choices', () => {
  const singleSpace = browserJevActionSpace(
    makeObservation([makeNode({ id: 'btn_only' })]),
  )
  const opAnswer: ChoiceAnswer = {
    choice: 'operation_0',
    confidence: 0.91,
    probabilities: {
      operation_0: 0.85,
      operation_1: 0.05,
      operation_2: 0.05,
      operation_3: 0.05,
    },
    type: 'choice',
  }
  const singleTargetResult = decideBrowserJevAction(
    makeSuccess({ operation: opAnswer }),
    singleSpace,
    POLICY,
  )
  assert.equal(singleTargetResult.status, 'advice')
  assert.equal(singleTargetResult.operation, 'CLICK')
  assert.equal(singleTargetResult.targetId, 'btn_only')
  assert.deepEqual(singleTargetResult.targetDistribution, { btn_only: 1 })
  assert.equal(singleTargetResult.confidence, 0.91)
  assert.equal(singleTargetResult.margin, 0.85 - 0.05)

  const multiSpace = browserJevActionSpace(
    makeObservation([
      makeNode({ id: 'btn_1', name: 'Save' }),
      makeNode({ id: 'btn_2', name: 'Cancel' }),
    ]),
  )

  const missingTarget = decideBrowserJevAction(
    makeSuccess({ operation: opAnswer }),
    multiSpace,
    POLICY,
  )
  assert.equal(missingTarget.status, 'manual-review')
  assert.equal(missingTarget.reason, 'invalid-target-answer')
  assert.equal('targetDistribution' in missingTarget, false)

  const uncertainTarget = decideBrowserJevAction(
    makeSuccess({
      operation: opAnswer,
      target_click: {
        choice: 'target_0',
        confidence: 0.9,
        probabilities: { target_0: 0.55, target_1: 0.45 },
        type: 'choice',
      },
    }),
    multiSpace,
    POLICY,
  )
  assert.equal(uncertainTarget.status, 'manual-review')
  assert.equal(uncertainTarget.reason, 'uncertain-target')
  assert.deepEqual(uncertainTarget.targetDistribution, {
    btn_1: 0.55,
    btn_2: 0.45,
  })

  const readyTarget = decideBrowserJevAction(
    makeSuccess({
      operation: opAnswer,
      target_click: {
        choice: 'target_1',
        confidence: 0.85,
        probabilities: { target_0: 0.1, target_1: 0.9 },
        type: 'choice',
      },
    }),
    multiSpace,
    POLICY,
  )
  assert.equal(readyTarget.status, 'advice')
  assert.equal(readyTarget.reason, 'manual-action-ready')
  assert.equal(readyTarget.operation, 'CLICK')
  assert.equal(readyTarget.targetId, 'btn_2')
  assert.equal(readyTarget.confidence, 0.85)
  assert.equal(readyTarget.margin, Math.min(0.85 - 0.05, 0.9 - 0.1))
  assert.deepEqual(readyTarget.targetDistribution, { btn_1: 0.1, btn_2: 0.9 })

  const emptyTargetSpace: BrowserJevActionSpace = {
    operations: ['CLICK', 'DONE'],
    targets: {},
  }
  const missingTargetList = decideBrowserJevAction(
    makeSuccess({
      operation: {
        choice: 'operation_0',
        confidence: 0.95,
        probabilities: { operation_0: 0.95, operation_1: 0.05 },
        type: 'choice',
      },
    }),
    emptyTargetSpace,
    POLICY,
  )
  assert.equal(missingTargetList.status, 'manual-review')
  assert.equal(missingTargetList.reason, 'invalid-target-answer')
})
