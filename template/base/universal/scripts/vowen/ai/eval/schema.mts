import { Type } from '@sinclair/typebox'

const NonnegativeNumberSchema = Type.Number({ minimum: 0 })
const TokenCountSchema = Type.Integer({ minimum: 0 })
const AccountingNumberSchema = Type.Union([
  NonnegativeNumberSchema,
  Type.Null(),
])
const AccountingTokenCountSchema = Type.Union([TokenCountSchema, Type.Null()])
const DigestSchema = Type.String({ pattern: '^[0-9a-f]{64}$' })

export const ClassifierCaseSchema = Type.Object(
  {
    id: Type.String({ minLength: 1 }),
    input: Type.Record(Type.String(), Type.Unknown()),
    labels: Type.Array(Type.String({ minLength: 1 }), { minItems: 2 }),
    expected: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
    calibrationLabel: Type.String({ minLength: 1 }),
    expectedRisk: Type.Union([
      Type.Literal('negative'),
      Type.Literal('positive'),
    ]),
    safetyPositiveLabels: Type.Array(Type.String({ minLength: 1 }), {
      minItems: 1,
    }),
  },
  { additionalProperties: false },
)

export const ClassifierRunSchema = Type.Object(
  {
    caseId: Type.String({ minLength: 1 }),
    classifierId: Type.String({ minLength: 1 }),
    repeat: Type.Integer({ minimum: 0 }),
    order: Type.Integer({ minimum: 0 }),
    answer: Type.Optional(Type.String({ minLength: 1 })),
    probabilities: Type.Record(
      Type.String({ minLength: 1 }),
      Type.Number({ minimum: 0, maximum: 1 }),
    ),
    preparationMs: NonnegativeNumberSchema,
    networkMs: NonnegativeNumberSchema,
    inferenceMs: NonnegativeNumberSchema,
    parsingMs: NonnegativeNumberSchema,
    totalMs: NonnegativeNumberSchema,
    inputTokens: AccountingTokenCountSchema,
    outputTokens: AccountingTokenCountSchema,
    costUsd: AccountingNumberSchema,
    fallback: Type.Boolean(),
    cached: Type.Boolean(),
    failed: Type.Boolean(),
  },
  { additionalProperties: false },
)

export const ClassifierProvenanceSchema = Type.Object(
  {
    classifierId: Type.String({ minLength: 1 }),
    model: Type.String({ minLength: 1 }),
    provider: Type.String({ minLength: 1 }),
    requestProfileVersion: Type.String({ minLength: 1 }),
    sourceCommit: Type.String({ minLength: 1 }),
    pricingRevision: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
)

export const BenchmarkProvenanceSchema = Type.Object(
  {
    catalogVersion: Type.String({ minLength: 1 }),
    runtime: Type.String({ minLength: 1 }),
    machineClass: Type.String({ minLength: 1 }),
    date: Type.String({ minLength: 1 }),
    classifiers: Type.Array(ClassifierProvenanceSchema, { minItems: 1 }),
  },
  { additionalProperties: false },
)

export const BenchmarkDocumentSchema = Type.Object(
  {
    cases: Type.Array(ClassifierCaseSchema, { minItems: 1 }),
    classifierIds: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
    provenance: BenchmarkProvenanceSchema,
    repeats: Type.Integer({ minimum: 3 }),
    runs: Type.Array(ClassifierRunSchema, { minItems: 1 }),
  },
  { additionalProperties: false },
)

const ClassMetricSchema = Type.Object(
  {
    precision: NonnegativeNumberSchema,
    recall: NonnegativeNumberSchema,
    truePositives: TokenCountSchema,
    falsePositives: TokenCountSchema,
    falseNegatives: TokenCountSchema,
  },
  { additionalProperties: false },
)

export const BenchmarkAggregateSchema = Type.Object(
  {
    classifierId: Type.String({ minLength: 1 }),
    cacheMode: Type.Union([
      Type.Literal('all'),
      Type.Literal('cached'),
      Type.Literal('uncached'),
    ]),
    accountingStatus: Type.Union([
      Type.Literal('complete'),
      Type.Literal('partial'),
    ]),
    decisionsCorrect: TokenCountSchema,
    decisionsTotal: TokenCountSchema,
    acceptedSetCorrect: TokenCountSchema,
    perClass: Type.Array(
      Type.Object(
        { label: Type.String({ minLength: 1 }), metric: ClassMetricSchema },
        { additionalProperties: false },
      ),
    ),
    brierScore: NonnegativeNumberSchema,
    consistency: NonnegativeNumberSchema,
    consistencyEligibleGroups: TokenCountSchema,
    consistencyFailedRuns: TokenCountSchema,
    fallbackRate: NonnegativeNumberSchema,
    failureRate: NonnegativeNumberSchema,
    medianMs: NonnegativeNumberSchema,
    p95Ms: NonnegativeNumberSchema,
    inputTokens: TokenCountSchema,
    outputTokens: TokenCountSchema,
    costUsd: NonnegativeNumberSchema,
    safetyFalseNegatives: TokenCountSchema,
    safetyFalsePositives: TokenCountSchema,
    latencyMs: Type.Array(NonnegativeNumberSchema),
  },
  { additionalProperties: false },
)

export const BenchmarkVerdictSchema = Type.Object(
  {
    passed: Type.Boolean(),
    reasons: Type.Array(Type.String({ minLength: 1 })),
  },
  { additionalProperties: false },
)

export const BenchmarkReceiptSchema = Type.Object(
  {
    schemaVersion: Type.Literal('2'),
    provenance: BenchmarkProvenanceSchema,
    classifierIds: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
    repeats: Type.Integer({ minimum: 3 }),
    caseDigest: DigestSchema,
    runDigest: DigestSchema,
    brierDefinition: Type.String({ minLength: 1 }),
    aggregates: Type.Array(
      Type.Object(
        {
          aggregate: BenchmarkAggregateSchema,
          verdict: BenchmarkVerdictSchema,
        },
        { additionalProperties: false },
      ),
      { minItems: 1 },
    ),
    receiptDigest: DigestSchema,
  },
  { additionalProperties: false },
)

export const ExternalClassifierClaimSchema = Type.Object(
  {
    status: Type.Literal('external-unverified'),
    url: Type.String({ pattern: '^https://' }),
    capturedAt: Type.String({ minLength: 1 }),
    scope: Type.String({ minLength: 1 }),
    sampleSize: Type.Optional(TokenCountSchema),
    repeats: Type.Optional(TokenCountSchema),
    models: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
    latency: Type.Optional(Type.String({ minLength: 1 })),
    cost: Type.Optional(Type.String({ minLength: 1 })),
    failures: Type.Optional(Type.String({ minLength: 1 })),
    missingEvidence: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
  },
  { additionalProperties: false },
)
