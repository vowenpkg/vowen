import { TONE_QUESTIONS } from './catalog.mts'
import { toneWireLabel } from './request.mts'
import {
  probabilityFor,
  validDistribution,
} from '../../ai/review/jev/types.mts'
import type {
  ChoiceAnswer,
  JudgmentQuestions,
  JudgmentSuccess,
} from '../../ai/typed-judgment/types.mts'
import type {
  ToneDistribution,
  ToneDistributions,
  ToneLabels,
} from './types.mts'

interface MutableToneDistributions {
  [dimension: string]: ToneDistribution
}

interface MutableToneLabels {
  [dimension: string]: string
}

export function parseToneLabels(result: JudgmentSuccess<JudgmentQuestions>):
  | {
      readonly confidence: number
      readonly distributions: ToneDistributions
      readonly labels: ToneLabels
    }
  | undefined {
  const distributions = Object.create(null) as MutableToneDistributions
  const labels = Object.create(null) as MutableToneLabels
  let confidence = 1
  const answers = result.answers as unknown as Readonly<Record<string, unknown>>
  for (const [key, question] of Object.entries(TONE_QUESTIONS)) {
    const answer = choiceAnswer(answers[key])
    const wireLabels = question.labels.map(toneWireLabel)
    if (!validDistribution(answer, wireLabels)) {
      return undefined
    }
    distributions[key] = Object.fromEntries(
      question.labels.map(label => [
        label,
        probabilityFor(answer, toneWireLabel(label)) ?? 0,
      ]),
    )
    const sorted = question.labels
      .map(label => ({
        __proto__: null,
        label,
        probability: probabilityFor(answer, toneWireLabel(label)) ?? 0,
      }))
      .toSorted((a, b) => b.probability - a.probability)
    labels[key] = sorted[0]!.label
    confidence = Math.min(confidence, answer!.confidence)
  }
  return Object.assign(Object.create(null), {
    confidence,
    distributions: distributions as ToneDistributions,
    labels: labels as ToneLabels,
  }) as {
    readonly confidence: number
    readonly distributions: ToneDistributions
    readonly labels: ToneLabels
  }
}

function choiceAnswer(value: unknown): ChoiceAnswer | undefined {
  return value !== null &&
    typeof value === 'object' &&
    (value as { readonly type?: unknown | undefined }).type === 'choice'
    ? (value as ChoiceAnswer)
    : undefined
}
