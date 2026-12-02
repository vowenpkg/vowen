import type {
  ChoiceQuestion,
  NoulQuestion,
  ScoreLevel,
  ScoreQuestion,
} from './types.mts'
import { snapshotJudgmentQuestions } from './validation.mts'

interface JudgmentQuestionOptions {
  readonly statePaths?: readonly string[] | undefined
}

type NoulCriteria = { readonly false: string; readonly true: string }

interface NoulQuestionOptions extends JudgmentQuestionOptions {
  readonly criteria?: NoulCriteria | undefined
}

interface ChoiceQuestionOptions extends JudgmentQuestionOptions {
  readonly openSet?: boolean | undefined
}

function isNoulCriteria(
  value: NoulCriteria | NoulQuestionOptions | undefined,
): value is NoulCriteria {
  return value !== undefined && 'false' in value
}

export function createNoulQuestion(
  instructions: string,
  options?: NoulCriteria | NoulQuestionOptions | undefined,
): NoulQuestion {
  const safeOptions = {
    __proto__: null,
    ...options,
  } as unknown as NoulCriteria | NoulQuestionOptions
  const criteria = isNoulCriteria(safeOptions)
    ? safeOptions
    : safeOptions.criteria
  const statePaths = isNoulCriteria(safeOptions)
    ? []
    : (safeOptions.statePaths ?? [])
  return snapshotJudgmentQuestions(
    {
      question:
        criteria === undefined
          ? { instructions, statePaths, type: 'noul' as const }
          : {
              criteria,
              instructions,
              statePaths,
              type: 'noul' as const,
            },
    },
    1,
  ).question
}

export function createChoiceQuestion<
  const Criteria extends Readonly<{ [label: string]: string }>,
>(
  instructions: string,
  criteria: Criteria,
  options: ChoiceQuestionOptions = {},
): ChoiceQuestion<Criteria> {
  return snapshotJudgmentQuestions(
    {
      question: {
        criteria,
        instructions,
        ...(options.openSet === true ? { openSet: true as const } : {}),
        statePaths: options.statePaths ?? [],
        type: 'choice',
      },
    },
    1,
  ).question as ChoiceQuestion<Criteria>
}

export function createScoreQuestion<const Levels extends readonly ScoreLevel[]>(
  instructions: string,
  levels: Levels,
  options: JudgmentQuestionOptions = {},
): ScoreQuestion<Levels> {
  return snapshotJudgmentQuestions(
    {
      question: {
        instructions,
        levels,
        statePaths: options.statePaths ?? [],
        type: 'score',
      },
    },
    1,
  ).question as ScoreQuestion<Levels>
}
