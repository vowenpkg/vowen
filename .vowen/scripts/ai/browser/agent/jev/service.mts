import { browserJevActionSpace } from './action-space.mts'
import type { BrowserJevEvaluateJudgment } from './adapter.mts'
import { verifyBrowserJevCompletion } from './completion-verification.mts'
import type { BrowserJevCompletionExpectation } from './completion-verification.mts'
import { decideBrowserJevAction } from './decisions.mts'
import { JudgmentError } from '../../../typed-judgment/errors.mts'
import {
  browserJevTextIsSafe,
  sanitizeBrowserJevObservation,
} from './observation.mts'
import {
  DEFAULT_BROWSER_JEV_POLICY,
  validateBrowserJevPolicy,
} from './policy.mts'
import { browserJevJudgmentRequest } from './questions.mts'
import type {
  BrowserJevObservation,
  BrowserJevPolicy,
  BrowserJevRawObservation,
  BrowserJevSelection,
} from './types.mts'

export interface BrowserJevCompletionCheck {
  readonly before: BrowserJevObservation
  readonly expectation: BrowserJevCompletionExpectation
}

export interface RouteBrowserJevOptions {
  readonly completionCheck?: BrowserJevCompletionCheck | undefined
  readonly evaluateJudgment?: BrowserJevEvaluateJudgment | undefined
  readonly policy?: BrowserJevPolicy | undefined
  readonly signal?: AbortSignal | undefined
  readonly now?: (() => number) | undefined
}

export function unavailableBrowserJevSelection(
  reason: string,
): BrowserJevSelection {
  return {
    confidence: 0,
    distribution: Object.freeze({}),
    margin: 0,
    reason,
    status: 'unavailable',
  }
}

function verifyDoneSelection(
  selection: BrowserJevSelection,
  observation: BrowserJevObservation,
  completionCheck: BrowserJevCompletionCheck | undefined,
): BrowserJevSelection {
  if (selection.operation !== 'DONE' || selection.status !== 'advice') {
    return selection
  }
  if (!completionCheck) {
    return {
      ...selection,
      reason: 'completion-verification-required',
      status: 'manual-review',
    }
  }
  const baseline = completionCheck.before
  const snapshotChanged =
    baseline.documentId !== observation.documentId ||
    baseline.freshnessToken !== observation.freshnessToken ||
    baseline.sessionRevision !== observation.sessionRevision
  if (
    baseline.sessionId !== observation.sessionId ||
    !snapshotChanged ||
    !verifyBrowserJevCompletion(
      baseline,
      observation,
      completionCheck.expectation,
    )
  ) {
    return {
      ...selection,
      reason: 'completion-not-verified',
      status: 'manual-review',
    }
  }
  return { ...selection, reason: 'completion-verified' }
}

export async function routeBrowserJevAction(
  task: string,
  input: BrowserJevRawObservation,
  options: RouteBrowserJevOptions = {},
): Promise<BrowserJevSelection> {
  const policy = validateBrowserJevPolicy(
    options.policy ?? DEFAULT_BROWSER_JEV_POLICY,
  )
  if (policy.mode === 'off') {
    return unavailableBrowserJevSelection('policy-disabled')
  }
  if (!options.evaluateJudgment) {
    return unavailableBrowserJevSelection('provider-unavailable')
  }
  if (!browserJevTextIsSafe(task)) {
    return unavailableBrowserJevSelection('unsafe-task')
  }
  let observation
  try {
    observation = sanitizeBrowserJevObservation(input, policy, {
      nowMs: options.now?.() ?? Date.now(),
    })
  } catch {
    return unavailableBrowserJevSelection('invalid-observation')
  }
  if (observation.unsupported.length > 0) {
    return {
      confidence: 0,
      distribution: Object.freeze({}),
      margin: 0,
      reason: `unsupported-${observation.unsupported.join(',')}`,
      status: 'manual-review',
    }
  }
  const actionSpace = browserJevActionSpace(observation)
  try {
    const result = await options.evaluateJudgment(
      browserJevJudgmentRequest(task, observation, actionSpace),
      { signal: options.signal },
    )
    if (options.signal?.aborted === true) {
      return unavailableBrowserJevSelection('cancelled')
    }
    return verifyDoneSelection(
      decideBrowserJevAction(result, actionSpace, policy),
      observation,
      options.completionCheck,
    )
  } catch (error) {
    const code = error instanceof JudgmentError ? error.code : 'failure'
    return unavailableBrowserJevSelection(`provider-${code}`)
  }
}
