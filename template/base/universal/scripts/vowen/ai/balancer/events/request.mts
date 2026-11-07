import { createChoiceQuestion } from '../../typed-judgment/questions.mts'
import type {
  ChoiceAnswer,
  JudgmentQuestions,
  JudgmentRequest,
  JudgmentUnavailable,
} from '../../typed-judgment/types.mts'
import { EVENT_JUDGMENT_ACTIONS } from './policy.mts'
import type {
  EventAction,
  EventJudgment,
  EventJudgmentEvaluator,
} from './types.mts'

export const EVENT_JUDGMENT_REVISION = 'event-orchestration-v1'
export const EVENT_QUESTION_KEY = 'event_action'
const EVENT_ACTION_LABELS: Readonly<Record<EventAction, string>> = {
  'append-task': 'append_task',
  'discard-duplicate': 'discard_duplicate',
  'human-attention': 'human_attention',
  queue: 'queue',
  'route-subagent': 'route_subagent',
  'wake-orchestrator': 'wake_orchestrator',
}

export type EventJudgmentRequestResult =
  | { readonly judgment: EventJudgment; readonly ok: true }
  | { readonly ok: false; readonly unavailable: JudgmentUnavailable }

export function eventJudgmentRequest(
  allowed: readonly EventAction[],
  state: Readonly<Record<string, unknown>>,
): JudgmentRequest<JudgmentQuestions> {
  const criteria = Object.fromEntries(
    EVENT_JUDGMENT_ACTIONS.filter(action => allowed.includes(action)).map(
      action => [EVENT_ACTION_LABELS[action], eventCriteria(action)],
    ),
  )
  const questions = {
    [EVENT_QUESTION_KEY]: createChoiceQuestion(
      'Choose the safest allowed action for this event.',
      criteria,
      {
        statePaths: [
          'deadline',
          'has_matching_owner',
          'outcome',
          'repository_relation',
          'source',
          'summary_category',
          'summary_length',
          'type',
          'urgency',
        ],
      },
    ),
  } as unknown as JudgmentQuestions
  return {
    profile: 'routing-v1',
    provenance: 'routing',
    questions,
    revision: EVENT_JUDGMENT_REVISION,
    state,
  }
}

export async function requestEventJudgment(
  evaluator: EventJudgmentEvaluator,
  allowed: readonly EventAction[],
  state: Readonly<Record<string, unknown>>,
  options?: { signal?: AbortSignal | undefined } | undefined,
): Promise<EventJudgmentRequestResult> {
  const configuration = { __proto__: null, ...options }
  const { signal } = configuration
  const result = await evaluator(eventJudgmentRequest(allowed, state), {
    signal,
  })
  if (!result.ok) {
    return { ok: false, unavailable: result }
  }
  const answers = result.answers as unknown as Record<string, unknown>
  const answer = answers[EVENT_QUESTION_KEY] as ChoiceAnswer<string> | undefined
  if (answer === undefined || answer.type !== 'choice') {
    throw new Error(
      'Event judgment rejected. Where: typed answer. Saw: no choice answer. Wanted: one event action distribution. Fix: retry through the shared judgment service.',
    )
  }
  return {
    judgment: {
      choices: Object.entries(answer.probabilities).map(
        ([label, probability]) => ({
          __proto__: null,
          id:
            Object.entries(EVENT_ACTION_LABELS).find(
              entry => entry[1] === label,
            )?.[0] ?? label,
          probability,
        }),
      ),
      requestId: result.receipt.providerRequestId,
    },
    ok: true,
  }
}

function eventCriteria(action: EventAction): string {
  if (action === 'wake-orchestrator') {
    return 'requires active orchestration, uncertain intent, or prompt attention'
  }
  if (action === 'route-subagent') {
    return 'belongs to an active matching owner with a typed inbox'
  }
  if (action === 'append-task') {
    return 'updates an active task without changing its objective'
  }
  if (action === 'queue') {
    return 'has low urgency and can wait for a bounded interval'
  }
  return 'requires a human decision or security response'
}
