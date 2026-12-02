import { JudgmentError, sanitizeJudgmentRequestId } from './errors.mts'
import { JUDGMENT_MODEL, JUDGMENT_ROUNDING_TOLERANCE } from './policy.mts'
import type {
  ChoiceQuestion,
  JudgmentAnswers,
  JudgmentQuestion,
  JudgmentQuestions,
  JudgmentReceipt,
  ScoreLevel,
  ScoreQuestion,
} from './types.mts'

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function finiteProbability(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1
  )
}

function exactKeys(
  actual: Record<string, unknown>,
  expected: readonly string[],
): boolean {
  const actualKeys = Object.keys(actual).toSorted()
  const expectedKeys = expected.toSorted()
  return (
    actualKeys.length === expectedKeys.length &&
    actualKeys.every((key, index) => key === expectedKeys[index])
  )
}

function probabilityMap(
  value: unknown,
  labels: readonly string[],
): { [key: string]: number } {
  const record = recordValue(value)
  if (record === undefined || !exactKeys(record, labels)) {
    throw new JudgmentError('invalid_response')
  }
  let sum = 0
  const output: { [key: string]: number } = Object.create(null)
  for (let index = 0, { length } = labels; index < length; index += 1) {
    const label = labels[index]!
    const probability = record[label]
    if (!finiteProbability(probability)) {
      throw new JudgmentError('invalid_response')
    }
    output[label] = probability
    sum += probability
  }
  if (Math.abs(sum - 1) > JUDGMENT_ROUNDING_TOLERANCE + Number.EPSILON) {
    throw new JudgmentError('invalid_response')
  }
  return Object.freeze(output)
}

function responseRequestId(
  response: Record<string, unknown>,
  headerRequestId?: string | undefined,
): string | undefined {
  const bodyRequestId = response['request_id']
  const raw =
    typeof bodyRequestId === 'string' ? bodyRequestId : headerRequestId
  return sanitizeJudgmentRequestId(raw)
}

function parseNoulAnswer(answer: Record<string, unknown>): unknown {
  if (!exactKeys(answer, ['noul', 'type'])) {
    throw new JudgmentError('invalid_response')
  }
  const probability = answer['noul']
  if (!finiteProbability(probability)) {
    throw new JudgmentError('invalid_response')
  }
  return Object.freeze({ probability, type: 'noul' })
}

function parseChoiceAnswer(
  answer: Record<string, unknown>,
  question: ChoiceQuestion<Readonly<{ [label: string]: string }>>,
): unknown {
  if (!exactKeys(answer, ['choice', 'confidence', 'probabilities', 'type'])) {
    throw new JudgmentError('invalid_response')
  }
  const confidence = answer['confidence']
  const choice = answer['choice']
  const labels = Object.keys(question.criteria)
  if (
    !finiteProbability(confidence) ||
    typeof choice !== 'string' ||
    !labels.includes(choice)
  ) {
    throw new JudgmentError('invalid_response')
  }
  return Object.freeze({
    choice,
    confidence,
    probabilities: probabilityMap(answer['probabilities'], labels),
    type: 'choice',
  })
}

function parseScoreAnswer(
  answer: Record<string, unknown>,
  question: ScoreQuestion<readonly ScoreLevel[]>,
): unknown {
  if (
    !exactKeys(answer, [
      'confidence',
      'legend',
      'probabilities',
      'score',
      'type',
    ])
  ) {
    throw new JudgmentError('invalid_response')
  }
  const confidence = answer['confidence']
  const score = answer['score']
  const indexes = question.levels.map((_, index) => String(index))
  const probabilities = probabilityMap(answer['probabilities'], indexes)
  const legend = recordValue(answer['legend'])
  if (
    !finiteProbability(confidence) ||
    typeof score !== 'number' ||
    !Number.isFinite(score) ||
    score < 0 ||
    score > question.levels.length - 1 ||
    legend === undefined ||
    !exactKeys(legend, indexes) ||
    indexes.some(
      (key, index) => legend[key] !== question.levels[index]!.situation,
    )
  ) {
    throw new JudgmentError('invalid_response')
  }
  const providerWeighted = question.levels.reduce(
    (total, _, index) => total + index * probabilities[String(index)]!,
    0,
  )
  if (
    Math.abs(providerWeighted - score) >
    JUDGMENT_ROUNDING_TOLERANCE + Number.EPSILON
  ) {
    throw new JudgmentError('invalid_response')
  }
  const weights = Object.freeze(
    Object.fromEntries(
      question.levels.map((level, index) => [
        level.label,
        probabilities[String(index)]!,
      ]),
    ),
  )
  const domainScore = question.levels.reduce(
    (total, level, index) =>
      total + level.score * probabilities[String(index)]!,
    0,
  )
  return Object.freeze({
    confidence,
    score: domainScore,
    type: 'score',
    weights,
  })
}

function parseJudgmentAnswer(
  value: unknown,
  question: JudgmentQuestion,
): unknown {
  const answer = recordValue(value)
  if (answer === undefined || answer['type'] !== question.type) {
    throw new JudgmentError('invalid_response')
  }
  if (question.type === 'noul') {
    return parseNoulAnswer(answer)
  }
  if (question.type === 'choice') {
    return parseChoiceAnswer(answer, question)
  }
  return parseScoreAnswer(answer, question)
}

function parseJudgmentReceipt(
  response: Record<string, unknown>,
  headerRequestId?: string | undefined,
): JudgmentReceipt {
  const usage = recordValue(response['usage'])
  const providerRequestId = responseRequestId(response, headerRequestId)
  if (
    response['model'] !== JUDGMENT_MODEL ||
    usage === undefined ||
    !exactKeys(usage, ['input_tokens', 'output_tokens'])
  ) {
    throw new JudgmentError('invalid_response')
  }
  const inputTokens = usage['input_tokens']
  const outputTokens = usage['output_tokens']
  if (
    typeof inputTokens !== 'number' ||
    !Number.isSafeInteger(inputTokens) ||
    inputTokens < 0 ||
    typeof outputTokens !== 'number' ||
    !Number.isSafeInteger(outputTokens) ||
    outputTokens < 0
  ) {
    throw new JudgmentError('invalid_response')
  }
  return Object.freeze({
    costStatus: 'unavailable' as const,
    model: JUDGMENT_MODEL,
    ...(providerRequestId === undefined ? {} : { providerRequestId }),
    usage: Object.freeze({ inputTokens, outputTokens }),
    usageStatus: 'provider-reported' as const,
  })
}

export function parseJudgmentResponse<Questions extends JudgmentQuestions>(
  value: unknown,
  questions: Questions,
  headerRequestId?: string | undefined,
): {
  readonly answers: JudgmentAnswers<Questions>
  readonly receipt: JudgmentReceipt
} {
  const response = recordValue(value)
  if (response === undefined) {
    throw new JudgmentError('invalid_response')
  }
  const expectedRoot = Object.hasOwn(response, 'request_id')
    ? ['answers', 'model', 'request_id', 'usage']
    : ['answers', 'model', 'usage']
  const answers = recordValue(response['answers'])
  if (
    !exactKeys(response, expectedRoot) ||
    answers === undefined ||
    !exactKeys(answers, Object.keys(questions))
  ) {
    throw new JudgmentError('invalid_response')
  }
  const parsed = new Map<string, unknown>()
  const entries = Object.entries(questions)
  for (let index = 0, { length } = entries; index < length; index += 1) {
    const { 0: key, 1: question } = entries[index]!
    parsed.set(key, parseJudgmentAnswer(answers[key], question))
  }
  return {
    answers: Object.freeze(
      Object.fromEntries(parsed),
    ) as JudgmentAnswers<Questions>,
    receipt: parseJudgmentReceipt(response, headerRequestId),
  }
}
