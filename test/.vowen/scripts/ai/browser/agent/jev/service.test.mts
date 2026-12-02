import assert from 'node:assert/strict'
import test from 'node:test'

import { sanitizeBrowserJevObservation } from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/observation.mts'
import { DEFAULT_BROWSER_JEV_POLICY } from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/policy.mts'
import type { BrowserJevJudgmentQuestions } from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/questions.mts'
import {
  routeBrowserJevAction,
  unavailableBrowserJevSelection,
} from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/service.mts'
import type {
  BrowserJevPolicy,
  BrowserJevRawNode,
  BrowserJevRawObservation,
} from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/types.mts'
import { JudgmentError } from '../../../../../../../.vowen/scripts/ai/typed-judgment/errors.mts'
import type {
  JudgmentAnswers,
  JudgmentReceipt,
  JudgmentResult,
} from '../../../../../../../.vowen/scripts/ai/typed-judgment/types.mts'

const ADVISORY_POLICY: BrowserJevPolicy = {
  ...DEFAULT_BROWSER_JEV_POLICY,
  mode: 'advisory',
}

const RECEIPT: JudgmentReceipt = {
  costStatus: 'unavailable',
  model: 'test-model',
  usage: { inputTokens: 10, outputTokens: 5 },
  usageStatus: 'provider-reported',
}

function makeRawNode(
  overrides: Partial<BrowserJevRawNode> = {},
): BrowserJevRawNode {
  return {
    enabled: true,
    frameId: 'frame_main',
    geometry: { height: 24, width: 100, x: 0, y: 0 },
    id: 'btn_1',
    name: 'Submit',
    role: 'button',
    ...overrides,
  }
}

function makeRawObservation(
  overrides: Partial<BrowserJevRawObservation> = {},
): BrowserJevRawObservation {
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
    capturedAtMs: 10_000,
    documentId: 'doc_1',
    durationMs: 20,
    freshnessToken: 'fresh_1',
    nodes: [makeRawNode()],
    sessionId: 'sess_1',
    sessionRevision: 1,
    surface: 'page',
    unsupported: [],
    ...overrides,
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

test('unavailableBrowserJevSelection builds a frozen-distribution unavailable result', () => {
  const result = unavailableBrowserJevSelection('policy-disabled')
  assert.deepEqual(result, {
    confidence: 0,
    distribution: {},
    margin: 0,
    reason: 'policy-disabled',
    status: 'unavailable',
  })
  assert.equal(Object.isFrozen(result.distribution), true)
})

test('routeBrowserJevAction guards policy, provider, task safety, observation validity, and unsupported features', async () => {
  await assert.rejects(
    () =>
      routeBrowserJevAction('Click submit', makeRawObservation(), {
        policy: { ...ADVISORY_POLICY, confidenceThreshold: 2 },
      }),
    /Browser JEV policy is invalid\./,
  )

  const disabledDefault = await routeBrowserJevAction(
    'Click submit',
    makeRawObservation(),
  )
  assert.equal(disabledDefault.reason, 'policy-disabled')
  assert.equal(disabledDefault.status, 'unavailable')

  const noProvider = await routeBrowserJevAction(
    'Click submit',
    makeRawObservation(),
    { policy: ADVISORY_POLICY },
  )
  assert.equal(noProvider.reason, 'provider-unavailable')

  const unsafeTask = await routeBrowserJevAction(
    'Read /Users/alice/notes.txt',
    makeRawObservation(),
    {
      evaluateJudgment: async () => makeSuccess({}),
      policy: ADVISORY_POLICY,
    },
  )
  assert.equal(unsafeTask.reason, 'unsafe-task')

  const invalidObservationWithNow = await routeBrowserJevAction(
    'Click submit',
    makeRawObservation({ capturedAtMs: 1000 }),
    {
      evaluateJudgment: async () => makeSuccess({}),
      now: () => 50_000,
      policy: ADVISORY_POLICY,
    },
  )
  assert.equal(invalidObservationWithNow.reason, 'invalid-observation')

  const invalidObservationDefaultNow = await routeBrowserJevAction(
    'Click submit',
    makeRawObservation({ capturedAtMs: 1000 }),
    {
      evaluateJudgment: async () => makeSuccess({}),
      policy: ADVISORY_POLICY,
    },
  )
  assert.equal(invalidObservationDefaultNow.reason, 'invalid-observation')

  const unsupported = await routeBrowserJevAction(
    'Click submit',
    makeRawObservation({
      capturedAtMs: 10_000,
      unsupported: ['frames', 'uploads'],
    }),
    {
      evaluateJudgment: async () => makeSuccess({}),
      now: () => 10_100,
      policy: ADVISORY_POLICY,
    },
  )
  assert.deepEqual(unsupported, {
    confidence: 0,
    distribution: {},
    margin: 0,
    reason: 'unsupported-frames,uploads',
    status: 'manual-review',
  })
})

test('routeBrowserJevAction handles provider errors, aborts, non-DONE actions, and DONE completion verification', async () => {
  const rawBase = makeRawObservation({
    nodes: [
      makeRawNode({
        id: 'status_1',
        name: 'Status',
        role: 'status',
        text: 'Pending',
      }),
    ],
  })
  const baseline = sanitizeBrowserJevObservation(rawBase, ADVISORY_POLICY, {
    nowMs: 10_100,
  })

  const judgmentErrorResult = await routeBrowserJevAction(
    'Wait for status',
    rawBase,
    {
      evaluateJudgment: async () => {
        throw new JudgmentError('timed_out')
      },
      now: () => 10_100,
      policy: ADVISORY_POLICY,
    },
  )
  assert.equal(judgmentErrorResult.reason, 'provider-timed_out')
  assert.equal(judgmentErrorResult.status, 'unavailable')

  const genericErrorResult = await routeBrowserJevAction(
    'Wait for status',
    rawBase,
    {
      evaluateJudgment: async () => {
        throw new Error('unexpected')
      },
      now: () => 10_100,
      policy: ADVISORY_POLICY,
    },
  )
  assert.equal(genericErrorResult.reason, 'provider-failure')

  const controller = new AbortController()
  const abortedResult = await routeBrowserJevAction(
    'Wait for status',
    rawBase,
    {
      evaluateJudgment: async () => {
        controller.abort()
        return makeSuccess({
          operation: {
            choice: 'operation_0',
            confidence: 0.95,
            probabilities: {
              operation_0: 0.9,
              operation_1: 0.05,
              operation_2: 0.05,
            },
            type: 'choice',
          },
        })
      },
      now: () => 10_100,
      policy: ADVISORY_POLICY,
      signal: controller.signal,
    },
  )
  assert.equal(abortedResult.reason, 'cancelled')
  assert.equal(abortedResult.status, 'unavailable')

  // Non-DONE advice passes through verifyDoneSelection unchanged
  const waitAdvice = await routeBrowserJevAction('Wait for status', rawBase, {
    evaluateJudgment: async () =>
      makeSuccess({
        operation: {
          choice: 'operation_0',
          confidence: 0.95,
          probabilities: {
            operation_0: 0.9,
            operation_1: 0.05,
            operation_2: 0.05,
          },
          type: 'choice',
        },
      }),
    now: () => 10_100,
    policy: ADVISORY_POLICY,
  })
  assert.equal(waitAdvice.status, 'advice')
  assert.equal(waitAdvice.operation, 'WAIT')
  assert.equal(waitAdvice.reason, 'manual-action-ready')

  // DONE with non-advice status (uncertain) passes through without completion check
  const uncertainDone = await routeBrowserJevAction('Check done', rawBase, {
    evaluateJudgment: async () =>
      makeSuccess({
        operation: {
          choice: 'operation_1',
          confidence: 0.5,
          probabilities: {
            operation_0: 0.05,
            operation_1: 0.9,
            operation_2: 0.05,
          },
          type: 'choice',
        },
      }),
    now: () => 10_100,
    policy: ADVISORY_POLICY,
  })
  assert.equal(uncertainDone.status, 'manual-review')
  assert.equal(uncertainDone.reason, 'uncertain-operation')

  const doneAnswer = makeSuccess({
    operation: {
      choice: 'operation_1',
      confidence: 0.96,
      probabilities: {
        operation_0: 0.02,
        operation_1: 0.95,
        operation_2: 0.03,
      },
      type: 'choice',
    },
  })

  // DONE advice without completionCheck
  const missingCheck = await routeBrowserJevAction('Check done', rawBase, {
    evaluateJudgment: async () => doneAnswer,
    now: () => 10_100,
    policy: ADVISORY_POLICY,
  })
  assert.equal(missingCheck.status, 'manual-review')
  assert.equal(missingCheck.reason, 'completion-verification-required')

  const rawUpdated = makeRawObservation({
    freshnessToken: 'fresh_2',
    nodes: [
      makeRawNode({
        id: 'status_1',
        name: 'Status',
        role: 'status',
        text: 'Saved',
      }),
    ],
  })

  // Different sessionId
  const wrongSession = await routeBrowserJevAction(
    'Check done',
    makeRawObservation({ ...rawUpdated, sessionId: 'sess_other' }),
    {
      completionCheck: {
        before: baseline,
        expectation: { name: 'Status', role: 'status', text: 'Saved' },
      },
      evaluateJudgment: async () => doneAnswer,
      now: () => 10_100,
      policy: ADVISORY_POLICY,
    },
  )
  assert.equal(wrongSession.status, 'manual-review')
  assert.equal(wrongSession.reason, 'completion-not-verified')

  // Same snapshot identity/revision (snapshotChanged === false)
  const unchangedSnapshot = await routeBrowserJevAction('Check done', rawBase, {
    completionCheck: {
      before: baseline,
      expectation: { name: 'Status', role: 'status', text: 'Saved' },
    },
    evaluateJudgment: async () => doneAnswer,
    now: () => 10_100,
    policy: ADVISORY_POLICY,
  })
  assert.equal(unchangedSnapshot.status, 'manual-review')
  assert.equal(unchangedSnapshot.reason, 'completion-not-verified')

  // Snapshot changed, but expectation not satisfied
  const failedExpectation = await routeBrowserJevAction(
    'Check done',
    makeRawObservation({
      ...rawBase,
      documentId: 'doc_2',
    }),
    {
      completionCheck: {
        before: baseline,
        expectation: { name: 'Status', role: 'status', text: 'Saved' },
      },
      evaluateJudgment: async () => doneAnswer,
      now: () => 10_100,
      policy: ADVISORY_POLICY,
    },
  )
  assert.equal(failedExpectation.status, 'manual-review')
  assert.equal(failedExpectation.reason, 'completion-not-verified')

  // Snapshot changed via sessionRevision and expectation verified
  const verifiedDone = await routeBrowserJevAction(
    'Check done',
    makeRawObservation({
      ...rawBase,
      nodes: [
        makeRawNode({
          id: 'status_1',
          name: 'Status',
          role: 'status',
          text: 'Saved',
        }),
      ],
      sessionRevision: 2,
    }),
    {
      completionCheck: {
        before: baseline,
        expectation: { name: 'Status', role: 'status', text: 'Saved' },
      },
      evaluateJudgment: async () => doneAnswer,
      now: () => 10_100,
      policy: ADVISORY_POLICY,
    },
  )
  assert.equal(verifiedDone.status, 'advice')
  assert.equal(verifiedDone.operation, 'DONE')
  assert.equal(verifiedDone.reason, 'completion-verified')
})
