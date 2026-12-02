import type {
  EventAction,
  EventDecision,
  EventPolicy,
  OrchestrationEvent,
} from './types.mts'

const MUST_WAKE = new Set([
  'approval',
  'cancel',
  'credential',
  'objective',
  'status',
])

function eventFallback(action: EventAction, reason: string): EventDecision {
  return {
    action,
    reason,
    distribution: [],
    confidence: 0,
    margin: 0,
  }
}

export function deterministicEventDecision(
  event: OrchestrationEvent,
  policy: EventPolicy,
  options?: { now?: number | undefined } | undefined,
): EventDecision | undefined {
  const configuration = { __proto__: null, ...options }
  const { now = Date.now() } = configuration

  if (event.summary.length > policy.maxSummaryCharacters) {
    return eventFallback('wake-orchestrator', 'summary-exceeds-bound')
  }
  if (event.type === 'user' && MUST_WAKE.has(event.intent ?? 'ordinary')) {
    return eventFallback('wake-orchestrator', `user-${event.intent}`)
  }
  if (event.securityAlert) {
    return eventFallback('human-attention', 'security-alert')
  }
  if (
    event.publishResult ||
    (event.requiredGate && event.outcome === 'failure')
  ) {
    return eventFallback('wake-orchestrator', 'required-result')
  }
  if (
    event.urgency === 'high' ||
    (event.deadlineMs !== undefined && event.deadlineMs <= now)
  ) {
    return eventFallback('wake-orchestrator', 'urgent-event')
  }
  return undefined
}

export const EVENT_JUDGMENT_ACTIONS: readonly EventAction[] = [
  'route-subagent',
  'append-task',
  'queue',
  'wake-orchestrator',
  'human-attention',
]
