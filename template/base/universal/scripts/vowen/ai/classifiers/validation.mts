import { JUDGMENT_MODEL, JUDGMENT_PROFILES } from '../typed-judgment/policy.mts'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { CLASSIFIER_REGISTRY } from './catalog.mts'
import { validateClassifierRevision } from './revision.mts'
import { CLASSIFIER_IDS } from './types.mts'
import type {
  ClassifierQuestionDefinition,
  ClassifierRegistryEntry,
} from './types.mts'

const IDENTIFIER = /^[a-z][a-z0-9_<>-]{0,63}$/u
const VERSION = /^[a-z0-9][a-z0-9._-]{0,63}$/u

function invalidScoreLevels(
  levels: ReadonlyArray<{
    readonly label: string
    readonly score: number
    readonly situation: string
  }>,
): boolean {
  return (
    levels.length < 2 ||
    levels.length > 10 ||
    levels.some(
      level =>
        !IDENTIFIER.test(level.label) ||
        !Number.isFinite(level.score) ||
        level.situation.trim().length === 0,
    )
  )
}

function invalidChoiceCriteria(
  criteria: Readonly<Record<string, string>>,
): boolean {
  return (
    Object.keys(criteria).length < 2 ||
    Object.entries(criteria).some(
      ([label, description]) =>
        !IDENTIFIER.test(label) || description.trim().length === 0,
    )
  )
}

function invalidNoulCriteria(
  criteria: { readonly false: string; readonly true: string } | undefined,
): boolean {
  return (
    criteria !== undefined &&
    (criteria.false.trim().length === 0 || criteria.true.trim().length === 0)
  )
}

function invalidGeneratedAnswerSpace(
  answerSpace: Extract<
    ClassifierQuestionDefinition['answerSpace'],
    { readonly kind: 'generated' }
  >,
): boolean {
  if (!VERSION.test(answerSpace.contractVersion)) {
    return true
  }
  if (answerSpace.primitive === 'choice') {
    return invalidChoiceCriteria(answerSpace.criteria)
  }
  if (answerSpace.primitive === 'score') {
    return invalidScoreLevels(answerSpace.levels)
  }
  return invalidNoulCriteria(answerSpace.criteria)
}

function answerSpaceErrors(question: ClassifierQuestionDefinition): string[] {
  const errors: string[] = []
  const answerSpace = question.answerSpace
  if (answerSpace.kind === 'choice') {
    if (invalidChoiceCriteria(answerSpace.criteria)) {
      errors.push(`question ${question.id} has an invalid fixed choice space`)
    }
  } else if (answerSpace.kind === 'score') {
    if (invalidScoreLevels(answerSpace.levels)) {
      errors.push(`question ${question.id} has invalid score levels`)
    }
  } else if (
    answerSpace.kind === 'generated' &&
    invalidGeneratedAnswerSpace(answerSpace)
  ) {
    errors.push(`question ${question.id} has an invalid generator contract`)
  }
  const noulCriteria =
    answerSpace.kind === 'noul' ||
    (answerSpace.kind === 'generated' && answerSpace.primitive === 'noul')
      ? answerSpace.criteria
      : undefined
  if (invalidNoulCriteria(noulCriteria)) {
    errors.push(`question ${question.id} has invalid noul criteria`)
  }
  return errors
}

function questionErrors(question: ClassifierQuestionDefinition): string[] {
  const errors = answerSpaceErrors(question)
  if (!IDENTIFIER.test(question.id)) {
    errors.push(`question ${question.id} has an invalid stable identifier`)
  }
  if (question.instructions.trim().length === 0) {
    errors.push(`question ${question.id} has empty instructions`)
  }
  return errors
}

function entryIdentityErrors(entry: ClassifierRegistryEntry): string[] {
  const errors: string[] = []
  if (
    entry.owner.trim().length === 0 ||
    entry.consumers.length === 0 ||
    entry.consumers.some(consumer => consumer.trim().length === 0)
  ) {
    errors.push(`${entry.id} has no owner or consumer`)
  }
  if (
    !VERSION.test(entry.questionRevision) ||
    !/^\d+$/u.test(entry.answerSpaceVersion) ||
    !Number.isSafeInteger(Number(entry.answerSpaceVersion)) ||
    Number(entry.answerSpaceVersion) < 1
  ) {
    errors.push(`${entry.id} has an invalid version`)
  }
  if (!(entry.requestProfileVersion in JUDGMENT_PROFILES)) {
    errors.push(`${entry.id} has an unknown request profile`)
  }
  if (
    entry.approvedModels.length !== 1 ||
    entry.approvedModels[0] !== JUDGMENT_MODEL
  ) {
    errors.push(`${entry.id} does not use the canonical model pin`)
  }
  return errors
}

function entryPolicyErrors(entry: ClassifierRegistryEntry): string[] {
  const errors: string[] = []
  if (
    entry.fallback.trim().length === 0 ||
    entry.thresholds.length === 0 ||
    entry.thresholds.some(
      threshold =>
        threshold.name.trim().length === 0 ||
        !Number.isFinite(threshold.value) ||
        threshold.value < 0 ||
        threshold.value > 1,
    )
  ) {
    errors.push(`${entry.id} has no valid fallback or thresholds`)
  }
  if (!['manual', 'off', 'report-only', 'shadow'].includes(entry.rolloutMode)) {
    errors.push(`${entry.id} has an action-authorizing rollout mode`)
  }
  return errors
}

function entryQuestionErrors(entry: ClassifierRegistryEntry): string[] {
  const errors: string[] = []
  if (
    entry.questions.length === 0 ||
    new Set(entry.questions.map(question => question.id)).size !==
      entry.questions.length
  ) {
    errors.push(`${entry.id} has missing or duplicate stable questions`)
  }
  errors.push(
    ...entry.questions
      .flatMap(questionErrors)
      .map(error => `${entry.id}: ${error}`),
  )
  return errors
}

function entryCorpusErrors(entry: ClassifierRegistryEntry): string[] {
  const errors: string[] = []
  if (
    entry.labeledCorpus.developmentFamily === entry.labeledCorpus.holdoutFamily
  ) {
    errors.push(`${entry.id} overlaps development and holdout families`)
  }
  return errors
}

function entryErrors(entry: ClassifierRegistryEntry): string[] {
  return [
    ...entryIdentityErrors(entry),
    ...entryPolicyErrors(entry),
    ...entryQuestionErrors(entry),
    ...entryCorpusErrors(entry),
  ]
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function promotionErrors(
  registry: readonly ClassifierRegistryEntry[],
): string[] {
  const registryById = new Map(registry.map(entry => [entry.id, entry]))
  return registry.flatMap(entry => {
    if (entry.promotion === undefined) {
      return []
    }
    const promotion = recordValue(entry.promotion)
    if (promotion?.['status'] !== 'promoted') {
      return [`${entry.id} has malformed promotion metadata`]
    }
    try {
      const verdict = validateClassifierRevision(
        promotion['evidence'],
        registryById,
      )
      return verdict.classifierId === entry.id
        ? []
        : [`${entry.id} promotion carries evidence for ${verdict.classifierId}`]
    } catch (error: unknown) {
      return [
        `${entry.id} has invalid promotion evidence: ${errorMessage(error)}`,
      ]
    }
  })
}

export function classifierRegistryErrors(
  options: {
    readonly registry?: readonly ClassifierRegistryEntry[] | undefined
  } = {},
): string[] {
  const registry = options.registry ?? CLASSIFIER_REGISTRY
  const errors: string[] = []
  const ids = registry.map(entry => entry.id)
  if (
    registry.length !== CLASSIFIER_IDS.length ||
    new Set(ids).size !== ids.length ||
    CLASSIFIER_IDS.some(id => !ids.includes(id))
  ) {
    errors.push(
      'classifier registry does not contain each required classifier once',
    )
  }
  errors.push(...registry.flatMap(entryErrors))
  errors.push(...promotionErrors(registry))
  return errors
}

export function validateClassifierRegistry(
  options: {
    readonly registry?: readonly ClassifierRegistryEntry[] | undefined
  } = {},
): void {
  const errors = classifierRegistryErrors(options)
  if (errors.length > 0) {
    throw new Error(
      `Classifier registry rejected. Where: canonical classifier catalog. Saw: ${errors.join('; ')}. Wanted: one safe versioned entry per consumer. Fix: correct the registry and retry.`,
    )
  }
}
