import { createLoopbackJudgmentClient } from '../../../typed-judgment/client.mts'
import type {
  JudgmentEvaluationOptions,
  JudgmentRequest,
  JudgmentResult,
} from '../../../typed-judgment/types.mts'
import type { BrowserJevJudgmentQuestions } from './questions.mts'

export type BrowserJevEvaluateJudgment = (
  request: JudgmentRequest<BrowserJevJudgmentQuestions>,
  evaluation?: JudgmentEvaluationOptions | undefined,
) => Promise<JudgmentResult<BrowserJevJudgmentQuestions>>

export interface BrowserJevAdapterOptions {
  readonly enabled?: boolean | undefined
  readonly evaluateJudgment?: BrowserJevEvaluateJudgment | undefined
  readonly externalTransmissionAccepted?: boolean | undefined
  readonly readCapability?: (() => Promise<string | undefined>) | undefined
  readonly signal?: AbortSignal | undefined
}

export type BrowserJevAdapter =
  | {
      readonly evaluateJudgment: BrowserJevEvaluateJudgment
      readonly ok: true
    }
  | {
      readonly ok: false
      readonly reason: 'cancelled' | 'egress-not-consented' | 'policy-disabled'
    }

export function prepareBrowserJevAdapter(
  options: BrowserJevAdapterOptions = {},
): BrowserJevAdapter {
  const safeOptions = { __proto__: null, ...options }
  if (safeOptions.enabled !== true) {
    return { ok: false, reason: 'policy-disabled' }
  }
  if (safeOptions.externalTransmissionAccepted !== true) {
    return { ok: false, reason: 'egress-not-consented' }
  }
  if (safeOptions.signal?.aborted) {
    return { ok: false, reason: 'cancelled' }
  }
  return {
    evaluateJudgment:
      safeOptions.evaluateJudgment ??
      createLoopbackJudgmentClient({
        readCapability: safeOptions.readCapability,
      }),
    ok: true,
  }
}
