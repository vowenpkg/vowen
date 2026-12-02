import { JudgmentError } from './errors.mts'
import { JUDGMENT_MODEL } from './policy.mts'
import type { JudgmentJson, JudgmentQuestion, ScoreLevel } from './types.mts'

function providerQuestion(question: JudgmentQuestion): JudgmentJson {
  if (question.type === 'noul') {
    return {
      ...(question.criteria === undefined
        ? {}
        : { criteria: question.criteria }),
      instructions: question.instructions,
      type: question.type,
    }
  }
  if (question.type === 'choice') {
    return {
      criteria: question.criteria,
      instructions: question.instructions,
      type: question.type,
    }
  }
  return {
    criteria: question.levels.map(level => level.situation),
    instructions: question.instructions,
    type: question.type,
  }
}

export function serializeJudgmentProviderRequest(
  state: JudgmentJson,
  questions: Readonly<Record<string, JudgmentQuestion>>,
): string {
  return JSON.stringify({
    model: JUDGMENT_MODEL,
    questions: Object.fromEntries(
      Object.entries(questions).map(([key, question]) => [
        key,
        providerQuestion(question),
      ]),
    ),
    state,
  })
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function exactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
): boolean {
  const actual = Object.keys(value).toSorted()
  const sortedExpected = expected.toSorted()
  return (
    actual.length === sortedExpected.length &&
    actual.every((key, index) => key === sortedExpected[index])
  )
}

export function providerQuestionAsDomain(value: unknown): JudgmentQuestion {
  const question = recordValue(value)
  if (question === undefined || typeof question['instructions'] !== 'string') {
    throw new JudgmentError('invalid_request')
  }
  const instructions = question['instructions']
  if (question['type'] === 'noul') {
    if (
      !exactKeys(
        question,
        question['criteria'] === undefined
          ? ['instructions', 'type']
          : ['criteria', 'instructions', 'type'],
      )
    ) {
      throw new JudgmentError('invalid_request')
    }
    return {
      ...(question['criteria'] === undefined
        ? {}
        : { criteria: question['criteria'] as never }),
      instructions,
      statePaths: [],
      type: 'noul',
    }
  }
  if (question['type'] === 'choice') {
    if (!exactKeys(question, ['criteria', 'instructions', 'type'])) {
      throw new JudgmentError('invalid_request')
    }
    return {
      criteria: question['criteria'] as never,
      instructions,
      statePaths: [],
      type: 'choice',
    }
  }
  if (
    question['type'] !== 'score' ||
    !exactKeys(question, ['criteria', 'instructions', 'type']) ||
    !Array.isArray(question['criteria'])
  ) {
    throw new JudgmentError('invalid_request')
  }
  return {
    instructions,
    levels: question['criteria'].map((situation, index) => ({
      __proto__: null,
      label: `level_${index}`,
      score: index,
      situation,
    })) as readonly ScoreLevel[],
    statePaths: [],
    type: 'score',
  }
}
