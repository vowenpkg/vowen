import { browserJevOperationNeedsTarget } from './action-space.mts'
import {
  browserJevOperationLabel,
  browserJevTargetLabel,
} from './questions.mts'
import type { BrowserJevJudgmentQuestions } from './questions.mts'
import { BROWSER_JEV_OPERATIONS } from './types.mts'
import type { BrowserJevActionSpace } from './action-space.mts'
import type {
  ChoiceAnswer,
  JudgmentResult,
} from '../../../typed-judgment/types.mts'
import type {
  BrowserJevOperation,
  BrowserJevPolicy,
  BrowserJevSelection,
} from './types.mts'

interface RankedAnswer {
  readonly choice: string
  readonly confidence: number
  readonly distribution: Readonly<Record<string, number>>
  readonly margin: number
}

function rankAnswer(
  answer: ChoiceAnswer | undefined,
  choices: readonly string[],
  labelFor: (index: number) => string,
): RankedAnswer | undefined {
  const labels = choices.map((_choice, index) => labelFor(index))
  if (!answerHasExpectedLabels(answer, labels)) {
    return undefined
  }
  const values = labels.map(label => answer.probabilities[label] as number)
  if (
    values.some(value => !Number.isFinite(value) || value < 0 || value > 1) ||
    Math.abs(values.reduce((sum, value) => sum + value, 0) - 1) > 0.000001
  ) {
    return undefined
  }
  const ranked = labels
    .map(label => ({
      __proto__: null,
      label,
      probability: answer.probabilities[label] as number,
    }))
    .toSorted((left, right) => right.probability - left.probability)
  if (ranked[0]?.label !== answer.choice) {
    return undefined
  }
  const choiceIndex = labels.indexOf(answer.choice)
  const choice = choices[choiceIndex]
  if (choice === undefined) {
    return undefined
  }
  return {
    __proto__: null,
    choice,
    confidence: answer.confidence,
    distribution: Object.freeze(
      Object.fromEntries(
        choices.map((domainChoice, index) => [
          domainChoice,
          answer.probabilities[labelFor(index)],
        ]),
      ),
    ),
    margin: (ranked[0]?.probability ?? 0) - (ranked[1]?.probability ?? 0),
  } as unknown as RankedAnswer
}

function answerHasExpectedLabels(
  answer: ChoiceAnswer | undefined,
  labels: readonly string[],
): answer is ChoiceAnswer {
  return (
    answer?.type === 'choice' &&
    Number.isFinite(answer.confidence) &&
    answer.confidence >= 0 &&
    answer.confidence <= 1 &&
    labels.includes(answer.choice) &&
    Object.keys(answer.probabilities).length === labels.length &&
    labels.every(label => Object.hasOwn(answer.probabilities, label))
  )
}

function uncertain(answer: RankedAnswer, policy: BrowserJevPolicy): boolean {
  return (
    answer.confidence < policy.confidenceThreshold ||
    answer.margin < policy.marginThreshold
  )
}

export function decideBrowserJevAction(
  result: JudgmentResult<BrowserJevJudgmentQuestions>,
  actionSpace: BrowserJevActionSpace,
  policy: BrowserJevPolicy,
): BrowserJevSelection {
  if (!result.ok) {
    return {
      confidence: 0,
      distribution: Object.freeze({}),
      margin: 0,
      reason: `provider-${result.status}`,
      status: 'unavailable',
    }
  }
  const operationAnswer = rankAnswer(
    result.answers['operation'],
    actionSpace.operations,
    browserJevOperationLabel,
  )
  if (!operationAnswer) {
    return {
      confidence: 0,
      distribution: Object.freeze({}),
      margin: 0,
      reason: 'invalid-operation-answer',
      status: 'manual-review',
    }
  }
  const operation = operationAnswer.choice as BrowserJevOperation
  if (!BROWSER_JEV_OPERATIONS.includes(operation)) {
    return {
      confidence: operationAnswer.confidence,
      distribution: operationAnswer.distribution,
      margin: operationAnswer.margin,
      reason: 'unknown-operation',
      status: 'manual-review',
    }
  }
  if (uncertain(operationAnswer, policy)) {
    return {
      confidence: operationAnswer.confidence,
      distribution: operationAnswer.distribution,
      margin: operationAnswer.margin,
      operation,
      reason: 'uncertain-operation',
      status: 'manual-review',
    }
  }
  if (operation === 'BLOCKED') {
    return {
      confidence: operationAnswer.confidence,
      distribution: operationAnswer.distribution,
      margin: operationAnswer.margin,
      operation,
      reason: 'judgment-blocked',
      status: 'blocked',
    }
  }
  if (!browserJevOperationNeedsTarget(operation)) {
    return {
      confidence: operationAnswer.confidence,
      distribution: operationAnswer.distribution,
      margin: operationAnswer.margin,
      operation,
      reason: 'manual-action-ready',
      status: 'advice',
    }
  }
  const labels = (actionSpace.targets[operation] ?? []).map(target => target.id)
  const targetAnswer =
    labels.length === 1
      ? {
          __proto__: null,
          choice: labels[0]!,
          confidence: 1,
          distribution: Object.freeze({ [labels[0]!]: 1 }),
          margin: 1,
        }
      : rankAnswer(
          result.answers[`target_${operation.toLowerCase()}`],
          labels,
          browserJevTargetLabel,
        )
  if (!targetAnswer || uncertain(targetAnswer, policy)) {
    return {
      confidence: operationAnswer.confidence,
      distribution: operationAnswer.distribution,
      margin: operationAnswer.margin,
      operation,
      reason: targetAnswer ? 'uncertain-target' : 'invalid-target-answer',
      status: 'manual-review',
      ...(targetAnswer
        ? { targetDistribution: targetAnswer.distribution }
        : {}),
    }
  }
  return {
    confidence: Math.min(operationAnswer.confidence, targetAnswer.confidence),
    distribution: operationAnswer.distribution,
    margin: Math.min(operationAnswer.margin, targetAnswer.margin),
    operation,
    reason: 'manual-action-ready',
    status: 'advice',
    targetDistribution: targetAnswer.distribution,
    targetId: targetAnswer.choice,
  }
}
