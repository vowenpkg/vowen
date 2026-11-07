import { Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'

import {
  BenchmarkDocumentSchema,
  BenchmarkReceiptSchema,
} from '../eval/schema.mts'
import { CLASSIFIER_IDS } from './types.mts'
import type { ClassifierRevisionEvidence } from './types.mts'

const ClassifierIdSchema = Type.Union(
  CLASSIFIER_IDS.map(classifierId => Type.Literal(classifierId)),
)
const CriteriaSchema = Type.Record(
  Type.String({ minLength: 1 }),
  Type.String({ minLength: 1 }),
)
const NoulCriteriaSchema = Type.Object(
  { false: Type.String({ minLength: 1 }), true: Type.String({ minLength: 1 }) },
  { additionalProperties: false },
)
const ScoreLevelsSchema = Type.Array(
  Type.Object(
    {
      label: Type.String({ minLength: 1 }),
      score: Type.Number(),
      situation: Type.String({ minLength: 1 }),
    },
    { additionalProperties: false },
  ),
  { minItems: 2 },
)
const AnswerSpaceSchema = Type.Union([
  Type.Object(
    { criteria: CriteriaSchema, kind: Type.Literal('choice') },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      criteria: Type.Optional(NoulCriteriaSchema),
      kind: Type.Literal('noul'),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal('score'),
      levels: ScoreLevelsSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      contractVersion: Type.String({ minLength: 1 }),
      criteria: CriteriaSchema,
      kind: Type.Literal('generated'),
      primitive: Type.Literal('choice'),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      contractVersion: Type.String({ minLength: 1 }),
      criteria: Type.Optional(NoulCriteriaSchema),
      kind: Type.Literal('generated'),
      primitive: Type.Literal('noul'),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      contractVersion: Type.String({ minLength: 1 }),
      kind: Type.Literal('generated'),
      levels: ScoreLevelsSchema,
      primitive: Type.Literal('score'),
    },
    { additionalProperties: false },
  ),
])
const QuestionSchema = Type.Object(
  {
    answerSpace: AnswerSpaceSchema,
    id: Type.String({ minLength: 1 }),
    instructions: Type.String({ minLength: 1 }),
    statePaths: Type.Array(Type.String()),
  },
  { additionalProperties: false },
)
const SnapshotSchema = Type.Object(
  {
    answerSpaceVersion: Type.String({ pattern: '^[1-9][0-9]*$' }),
    benchmarkClassifierId: Type.String({ minLength: 1 }),
    classifierId: ClassifierIdSchema,
    evaluationSemantics: Type.String({ minLength: 1 }),
    questionRevision: Type.String({ minLength: 1 }),
    questions: Type.Array(QuestionSchema, { minItems: 1 }),
    sourceRevision: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
)
const DigestSchema = Type.String({ pattern: '^[0-9a-f]{64}$' })
const ClassifierRevisionEvidenceSchema = Type.Object(
  {
    baseline: SnapshotSchema,
    candidate: SnapshotSchema,
    caseFamilies: Type.Array(
      Type.Object(
        {
          caseId: Type.String({ minLength: 1 }),
          familyId: Type.String({ minLength: 1 }),
          partition: Type.Union([
            Type.Literal('development'),
            Type.Literal('holdout'),
          ]),
        },
        { additionalProperties: false },
      ),
      { minItems: 2 },
    ),
    changedQuestionIds: Type.Array(Type.String({ minLength: 1 }), {
      minItems: 1,
      maxItems: 2,
    }),
    classifierId: ClassifierIdSchema,
    corpusDigest: DigestSchema,
    failingCaseIds: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
    receipt: BenchmarkReceiptSchema,
    recordedBenchmark: BenchmarkDocumentSchema,
    receiptDigest: DigestSchema,
    schemaVersion: Type.Literal('1'),
  },
  { additionalProperties: false },
)

export function classifierRevisionEvidenceValue(
  value: unknown,
): ClassifierRevisionEvidence {
  if (!Value.Check(ClassifierRevisionEvidenceSchema, value)) {
    throw new Error(
      'Classifier revision rejected. Where: promotion evidence. Saw: a malformed evidence object. Wanted: the complete strict revision evidence schema. Fix: correct every evidence field and retry.',
    )
  }
  return value as ClassifierRevisionEvidence
}
