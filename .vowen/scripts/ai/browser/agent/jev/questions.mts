import { browserJevOperationNeedsTarget } from './action-space.mts'
import type { BrowserJevActionSpace } from './action-space.mts'
import { createChoiceQuestion } from '../../../typed-judgment/questions.mts'
import type {
  ChoiceQuestion,
  JudgmentQuestions,
  JudgmentRequest,
} from '../../../typed-judgment/types.mts'
import { snapshotJudgmentQuestions } from '../../../typed-judgment/validation.mts'
import type { BrowserJevObservation, BrowserJevOperation } from './types.mts'
import { scanSecretValues } from '../../../../../../packages/ai/catalog/hooks/vowen/_shared/token-patterns.mts'

export function browserJevOperationLabel(index: number): string {
  return `operation_${index}`
}

export function browserJevTargetLabel(index: number): string {
  return `target_${index}`
}

export type BrowserJevJudgmentQuestions = JudgmentQuestions &
  Readonly<Record<string, ChoiceQuestion<Readonly<Record<string, string>>>>>

function operationCriterion(operation: BrowserJevOperation): string {
  if (operation === 'DONE') {
    return 'the requested result is already visible and independently verifiable'
  }
  if (operation === 'BLOCKED') {
    return 'no safe compatible action can advance the task'
  }
  if (operation === 'WAIT') {
    return 'the page is changing and needs a bounded pause before observation'
  }
  return `a safe ${operation.toLowerCase()} action advances the stated task`
}

export function browserJevJudgmentRequest(
  task: string,
  observation: BrowserJevObservation,
  actionSpace: BrowserJevActionSpace,
): JudgmentRequest<BrowserJevJudgmentQuestions> {
  const questions: Record<
    string,
    ChoiceQuestion<Readonly<Record<string, string>>>
  > = {
    operation: createChoiceQuestion(
      'Choose one safe operation using only the structured observation.',
      Object.fromEntries(
        actionSpace.operations.map((operation, index) => [
          browserJevOperationLabel(index),
          operationCriterion(operation),
        ]),
      ),
      { statePaths: ['nodes', 'task'] },
    ),
  }
  for (const operation of actionSpace.operations) {
    if (!browserJevOperationNeedsTarget(operation)) {
      continue
    }
    const targets = actionSpace.targets[operation] ?? []
    if (targets.length === 1) {
      continue
    }
    const questionKey = `target_${operation.toLowerCase()}`
    questions[questionKey] = createChoiceQuestion(
      `Choose the observed target for ${operation}. This answer is ignored unless ${operation} is selected.`,
      Object.fromEntries(
        targets.map((target, index) => [
          browserJevTargetLabel(index),
          `${target.role}; accessible name ${JSON.stringify(target.name)}; frame ${target.frameId}; observed node ${JSON.stringify(target.id)}`,
        ]),
      ),
      { statePaths: ['nodes'] },
    )
  }
  const request = Object.freeze({
    profile: 'explicit-v1',
    provenance: 'explicit',
    questions: snapshotJudgmentQuestions(
      questions as BrowserJevJudgmentQuestions,
      Object.keys(questions).length,
    ),
    revision: `${observation.documentId}:${observation.freshnessToken}`,
    state: Object.freeze({
      capabilities: observation.capabilities,
      documentId: observation.documentId,
      nodes: observation.nodes,
      task: task.slice(0, 240),
    }),
  })
  if (scanSecretValues(JSON.stringify(request))) {
    throw new Error(
      'Browser JEV request contains a secret. Where: assembled judgment state. Saw: credential-like content; wanted a bounded secret-free request. Fix: remove the sensitive node before judgment.',
    )
  }
  return request
}
