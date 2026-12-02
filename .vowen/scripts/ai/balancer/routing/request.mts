import { createChoiceQuestion as createTypedChoiceQuestion } from '../../typed-judgment/questions.mts'
import { routingCriteria } from './rubric.mts'
import { ROUTING_PROFILE_VERSION } from './types.mts'
import type {
  JudgmentQuestionKey,
  JudgmentRequest,
} from '../../typed-judgment/types.mts'
import type {
  RoutingCandidate,
  RoutingJudgment,
  RoutingJudgmentEvaluator,
  RoutingQuestions,
  TaskDescriptor,
} from './types.mts'

export const ROUTING_QUESTION_KEY = 'routing_choice' as JudgmentQuestionKey

export function routingChoiceLabels(
  candidates: readonly RoutingCandidate[],
): ReadonlyMap<string, string> {
  return new Map(
    candidates.map((candidate, index) => [`candidate_${index}`, candidate.id]),
  )
}

export function createChoiceQuestion(
  instructions: string,
  criteria: Readonly<Record<string, string>>,
) {
  return createTypedChoiceQuestion(instructions, criteria)
}

export function routingJudgmentRequest(
  task: TaskDescriptor,
  candidates: readonly RoutingCandidate[],
): JudgmentRequest<RoutingQuestions> {
  const criteria = Object.fromEntries(
    candidates.map((candidate, index) => [
      `candidate_${index}`,
      routingCriteria(candidate, task),
    ]),
  )
  const questions = {
    [ROUTING_QUESTION_KEY]: createChoiceQuestion(
      'Choose the least costly eligible candidate that can complete the task safely.',
      criteria,
    ),
  } as RoutingQuestions
  return {
    profile: 'routing-v1',
    provenance: 'routing',
    questions,
    revision: ROUTING_PROFILE_VERSION,
    state: {
      access: task.access,
      blastRadius: task.blastRadius,
      breadth: task.breadth,
      capabilities: task.capabilities,
      category: task.category,
      context: task.context,
      duration: task.duration,
      independentAuthorship: task.independentAuthorship,
      network: task.network,
      repositoryRules: task.repositoryRules,
      reversibility: task.reversibility,
      taskClass: task.taskClass,
    },
  }
}

export async function requestRoutingJudgment(
  evaluator: RoutingJudgmentEvaluator,
  task: TaskDescriptor,
  candidates: readonly RoutingCandidate[],
  options?: { signal?: AbortSignal | undefined } | undefined,
): Promise<RoutingJudgment> {
  const configuration = { __proto__: null, ...options }
  const { signal } = configuration

  const result = await evaluator(routingJudgmentRequest(task, candidates), {
    signal,
  })
  if (!result.ok) {
    throw new Error(result.code)
  }
  const answer = result.answers[ROUTING_QUESTION_KEY]
  if (answer === undefined) {
    throw new Error('Routing judgment omitted its required answer.')
  }
  const labels = routingChoiceLabels(candidates)
  return {
    choices: Object.entries(answer.probabilities).map(
      ([label, probability]) => ({
        __proto__: null,
        id: labels.get(label) ?? label,
        probability,
      }),
    ),
    confidence: answer.confidence,
    requestId: result.receipt.providerRequestId,
    model: { provider: 'typesafe', id: result.receipt.model },
    durationMs: 0,
    inputTokens: result.receipt.usage.inputTokens,
    outputTokens: result.receipt.usage.outputTokens,
    costStatus: result.receipt.costStatus,
  }
}
