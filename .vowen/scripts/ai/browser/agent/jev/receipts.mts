import crypto from 'node:crypto'

import { BROWSER_JEV_POLICY_VERSION } from './policy.mts'
import type { JudgmentReceipt } from '../../../typed-judgment/types.mts'
import type { BrowserJevObservation, BrowserJevSelection } from './types.mts'

export interface BrowserJevMetrics {
  readonly actions: number
  readonly completionAccurate: boolean
  readonly decisionLatencyMs: number
  readonly helperCalls: number
  readonly protocolCalls: number
  readonly retries: number
  readonly staleDecisions: number
  readonly taskLatencyMs: number
}

export interface BrowserJevReceipt {
  readonly capturedAtMs: number
  readonly decision: BrowserJevSelection
  readonly judgment?: JudgmentReceipt | undefined
  readonly metrics: BrowserJevMetrics
  readonly observationDigest: string
  readonly policyVersion: string
  readonly recordedAtMs: number
}

function validCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0
}

export function createBrowserJevReceipt(
  observation: BrowserJevObservation,
  decision: BrowserJevSelection,
  metrics: BrowserJevMetrics,
  options?:
    | {
        judgment?: JudgmentReceipt | undefined
        recordedAtMs?: number | undefined
      }
    | undefined,
): BrowserJevReceipt {
  const configuration = {
    __proto__: null,
    ...options,
  }
  const { judgment, recordedAtMs = Date.now() } = configuration

  if (
    ![
      metrics.actions,
      metrics.helperCalls,
      metrics.protocolCalls,
      metrics.retries,
      metrics.staleDecisions,
    ].every(validCount) ||
    !Number.isFinite(metrics.decisionLatencyMs) ||
    metrics.decisionLatencyMs < 0 ||
    !Number.isFinite(metrics.taskLatencyMs) ||
    metrics.taskLatencyMs < 0
  ) {
    throw new Error(
      'Browser JEV metrics are invalid. Where: action receipt. Saw: negative or non-finite measurement; wanted nonnegative finite timings and integer counters. Fix: repair metric collection.',
    )
  }
  const observationDigest = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        documentId: observation.documentId,
        freshnessToken: observation.freshnessToken,
        nodeIds: observation.nodes.map(node => node.id),
        sessionId: observation.sessionId,
        sessionRevision: observation.sessionRevision,
      }),
    )
    .digest('hex')
  return Object.freeze({
    capturedAtMs: observation.capturedAtMs,
    decision: Object.freeze({ ...decision }),
    ...(judgment ? { judgment: Object.freeze({ ...judgment }) } : {}),
    metrics: Object.freeze({ ...metrics }),
    observationDigest,
    policyVersion: BROWSER_JEV_POLICY_VERSION,
    recordedAtMs,
  })
}
