import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import test from 'node:test'

import { BROWSER_JEV_POLICY_VERSION } from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/policy.mts'
import {
  createBrowserJevReceipt,
  type BrowserJevMetrics,
} from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/receipts.mts'
import type {
  BrowserJevObservation,
  BrowserJevSelection,
} from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/types.mts'
import type { JudgmentReceipt } from '../../../../../../../.vowen/scripts/ai/typed-judgment/types.mts'

function makeObservation(): BrowserJevObservation {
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
    capturedAtMs: 12_345,
    documentId: 'doc_1',
    durationMs: 18,
    excludedNodes: 1,
    freshnessToken: 'fresh_9',
    nodes: [
      {
        enabled: true,
        frameId: 'frame_main',
        geometry: { height: 24, width: 80, x: 0, y: 0 },
        id: 'btn_1',
        name: 'Continue',
        occluded: false,
        options: [],
        role: 'button',
        scrollable: false,
      },
    ],
    sessionId: 'sess_7',
    sessionRevision: 2,
    surface: 'page',
    unsupported: [],
  }
}

function makeSelection(): BrowserJevSelection {
  return {
    confidence: 0.95,
    distribution: { CLICK: 0.95, WAIT: 0.05 },
    margin: 0.9,
    operation: 'CLICK',
    reason: 'manual-action-ready',
    status: 'advice',
    targetId: 'btn_1',
  }
}

function makeMetrics(
  overrides: Partial<BrowserJevMetrics> = {},
): BrowserJevMetrics {
  return {
    actions: 1,
    completionAccurate: true,
    decisionLatencyMs: 42.5,
    helperCalls: 1,
    protocolCalls: 2,
    retries: 0,
    staleDecisions: 0,
    taskLatencyMs: 150,
    ...overrides,
  }
}

test('createBrowserJevReceipt computes digest, freezes nested fields, and handles optional judgment/timestamp', () => {
  const observation = makeObservation()
  const decision = makeSelection()
  const metrics = makeMetrics()
  const judgment: JudgmentReceipt = {
    costStatus: 'unavailable',
    model: 'test-model',
    providerRequestId: 'req_1',
    usage: { inputTokens: 12, outputTokens: 4 },
    usageStatus: 'provider-reported',
  }

  const expectedDigest = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        documentId: 'doc_1',
        freshnessToken: 'fresh_9',
        nodeIds: ['btn_1'],
        sessionId: 'sess_7',
        sessionRevision: 2,
      }),
    )
    .digest('hex')

  const receiptWithOptions = createBrowserJevReceipt(
    observation,
    decision,
    metrics,
    { judgment, recordedAtMs: 99_999 },
  )

  assert.equal(Object.isFrozen(receiptWithOptions), true)
  assert.equal(Object.isFrozen(receiptWithOptions.decision), true)
  assert.equal(Object.isFrozen(receiptWithOptions.metrics), true)
  assert.equal(Object.isFrozen(receiptWithOptions.judgment), true)
  assert.notEqual(receiptWithOptions.decision, decision)
  assert.notEqual(receiptWithOptions.metrics, metrics)
  assert.notEqual(receiptWithOptions.judgment, judgment)
  assert.deepEqual(receiptWithOptions, {
    capturedAtMs: 12_345,
    decision,
    judgment,
    metrics,
    observationDigest: expectedDigest,
    policyVersion: BROWSER_JEV_POLICY_VERSION,
    recordedAtMs: 99_999,
  })

  const before = Date.now()
  const receiptWithoutOptions = createBrowserJevReceipt(
    observation,
    decision,
    metrics,
  )
  const after = Date.now()

  assert.equal('judgment' in receiptWithoutOptions, false)
  assert.equal(receiptWithoutOptions.recordedAtMs >= before, true)
  assert.equal(receiptWithoutOptions.recordedAtMs <= after, true)
})

test('createBrowserJevReceipt rejects negative, fractional, or non-finite metrics', () => {
  const observation = makeObservation()
  const decision = makeSelection()

  const integerFields = [
    'actions',
    'helperCalls',
    'protocolCalls',
    'retries',
    'staleDecisions',
  ] as const

  for (const field of integerFields) {
    for (const badValue of [-1, 1.5, Number.NaN]) {
      assert.throws(
        () =>
          createBrowserJevReceipt(
            observation,
            decision,
            makeMetrics({ [field]: badValue }),
          ),
        /Browser JEV metrics are invalid\./,
      )
    }
  }

  for (const field of ['decisionLatencyMs', 'taskLatencyMs'] as const) {
    for (const badValue of [-0.1, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () =>
          createBrowserJevReceipt(
            observation,
            decision,
            makeMetrics({ [field]: badValue }),
          ),
        /Browser JEV metrics are invalid\./,
      )
    }
  }
})
