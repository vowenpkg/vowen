import { sanitizeBrowserJevObservation } from './observation.mts'
import {
  DEFAULT_BROWSER_JEV_POLICY,
  validateBrowserJevPolicy,
} from './policy.mts'
import { routeBrowserJevAction } from './service.mts'
import { unavailableBrowserJevSelection } from './service.mts'
import type { RouteBrowserJevOptions } from './service.mts'
import type {
  BrowserJevObservation,
  BrowserJevRawObservation,
  BrowserJevSelection,
} from './types.mts'

export interface BrowserJevManualRoute {
  readonly observation?: BrowserJevObservation | undefined
  readonly selection: BrowserJevSelection
}

export async function routeManualBrowserTaskAction(
  task: {
    readonly observeStructured: () => Promise<BrowserJevRawObservation>
    readonly sessionId: string
  },
  instruction: string,
  options: RouteBrowserJevOptions = {},
): Promise<BrowserJevManualRoute> {
  let structured: BrowserJevRawObservation
  try {
    structured = await task.observeStructured()
  } catch {
    return Object.freeze({
      selection: unavailableBrowserJevSelection('observation-unavailable'),
    })
  }
  if (task.sessionId !== structured.sessionId) {
    return Object.freeze({
      selection: unavailableBrowserJevSelection('detached-observation'),
    })
  }
  const policy = validateBrowserJevPolicy(
    options.policy ?? DEFAULT_BROWSER_JEV_POLICY,
  )
  const nowMs = options.now?.() ?? Date.now()
  let observation: BrowserJevObservation
  try {
    observation = sanitizeBrowserJevObservation(structured, policy, {
      nowMs: nowMs,
    })
  } catch {
    return Object.freeze({
      selection: unavailableBrowserJevSelection('invalid-observation'),
    })
  }
  const selection = await routeBrowserJevAction(instruction, structured, {
    ...options,
    now: () => nowMs,
    policy,
  })
  return Object.freeze({ observation, selection })
}
