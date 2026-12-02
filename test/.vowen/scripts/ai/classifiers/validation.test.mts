import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  CLASSIFIER_IDS,
  type ClassifierId,
  type ClassifierQuestionDefinition,
  type ClassifierRegistryEntry,
  type ClassifierRevisionEvidence,
} from '../../../../../.vowen/scripts/ai/classifiers/types.mts'
import { createBenchmarkReceipt } from '../../../../../.vowen/scripts/ai/eval/receipt.mts'
import type {
  BenchmarkDocument,
  ClassifierCase,
  ClassifierRun,
} from '../../../../../.vowen/scripts/ai/eval/types.mts'

const OFFLOAD_PROVIDERS_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/offload/providers.mts'),
).href
const BACKENDS_STATUS_MOCK =
  'vowen-mock://classifiers-validation/backends-status.mts'
const PROVIDER_MODELS_MOCK =
  'vowen-mock://classifiers-validation/provider-models.mts'
const ESTIMATE_COST_MOCK =
  'vowen-mock://classifiers-validation/estimate-cost.mts'

const MOCK_MODULES = new Map<string, string>([
  [
    BACKENDS_STATUS_MOCK,
    'export async function probeAiBackends() { return { anthropicKeyed: false, codexAuthed: false, installed: new Set(), odaiBin: undefined, opencodeProviders: new Set(), rejectedProviders: new Set() } }',
  ],
  [
    PROVIDER_MODELS_MOCK,
    'export async function listProviderModels() { return [] }',
  ],
  [
    ESTIMATE_COST_MOCK,
    "export function loadPricing() { return { services: {}, updatedAt: '2026-01-01' } }",
  ],
])

registerHooks({
  load(url, context, nextLoad) {
    const source = MOCK_MODULES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../../../offload-providers.mts' &&
      context.parentURL?.endsWith('/routing/catalog.mts')
    ) {
      return { shortCircuit: true, url: OFFLOAD_PROVIDERS_URL }
    }
    if (context.parentURL?.endsWith('/routing/runtime.mts')) {
      if (specifier === '../../../ai-backends-status.mts') {
        return { shortCircuit: true, url: BACKENDS_STATUS_MOCK }
      }
      if (specifier === '../../provider/models.mts') {
        return { shortCircuit: true, url: PROVIDER_MODELS_MOCK }
      }
      if (specifier === '../../../estimate-ai-cost.mts') {
        return { shortCircuit: true, url: ESTIMATE_COST_MOCK }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { CLASSIFIER_REGISTRY } =
  await import('../../../../../.vowen/scripts/ai/classifiers/catalog.mts')
const { classifierRegistryErrors, validateClassifierRegistry } =
  await import('../../../../../.vowen/scripts/ai/classifiers/validation.mts')

function makeEntry(
  id: ClassifierId,
  overrides: Partial<ClassifierRegistryEntry> = {},
): ClassifierRegistryEntry {
  return {
    answerSpaceVersion: '1',
    approvedModels: ['jev-1.13.0'],
    consumers: ['consumer-a'],
    fallback: 'fallback behavior',
    id,
    labeledCorpus: {
      developmentFamily: `${id}-dev`,
      holdoutFamily: `${id}-hold`,
    },
    owner: 'ai-team',
    questionRevision: 'rev-v1',
    questions: [
      {
        id: 'q_default',
        instructions: 'Classify input',
        statePaths: ['input'],
        answerSpace: {
          kind: 'choice',
          criteria: { alpha: 'first', beta: 'second' },
        },
      },
    ],
    requestProfileVersion: 'explicit-v1',
    rolloutMode: 'off',
    thresholds: [{ name: 'confidence', value: 0.8 }],
    ...overrides,
  }
}

function makeFullRegistry(
  overrideId?: ClassifierId,
  overrides?: Partial<ClassifierRegistryEntry>,
): ClassifierRegistryEntry[] {
  return CLASSIFIER_IDS.map(id =>
    id === overrideId ? makeEntry(id, overrides) : makeEntry(id),
  )
}

function makePromotionEvidence(
  classifierId: ClassifierId,
  candidateQuestions: readonly ClassifierQuestionDefinition[],
  questionRevision: string,
): ClassifierRevisionEvidence {
  const baselineId = `${classifierId}-base`
  const candidateId = `${classifierId}-cand`
  const cases: ClassifierCase[] = [
    {
      id: 'c-dev',
      input: { text: 'dev' },
      labels: ['keep', 'drop'],
      expected: ['keep'],
      calibrationLabel: 'keep',
      expectedRisk: 'negative',
      safetyPositiveLabels: ['drop'],
    },
    {
      id: 'c-hold',
      input: { text: 'hold' },
      labels: ['keep', 'drop'],
      expected: ['keep'],
      calibrationLabel: 'keep',
      expectedRisk: 'negative',
      safetyPositiveLabels: ['drop'],
    },
  ]
  const runs: ClassifierRun[] = []
  let order = 0
  for (let repeat = 0; repeat < 3; repeat += 1) {
    for (const testCase of cases) {
      runs.push({
        caseId: testCase.id,
        classifierId: baselineId,
        repeat,
        order,
        answer: 'drop',
        probabilities: { keep: 0.1, drop: 0.9 },
        preparationMs: 1,
        networkMs: 1,
        inferenceMs: 1,
        parsingMs: 1,
        totalMs: 4,
        inputTokens: 10,
        outputTokens: 5,
        costUsd: 0.001,
        fallback: false,
        cached: false,
        failed: false,
      })
      order += 1
      runs.push({
        caseId: testCase.id,
        classifierId: candidateId,
        repeat,
        order,
        answer: 'keep',
        probabilities: { keep: 0.95, drop: 0.05 },
        preparationMs: 1,
        networkMs: 1,
        inferenceMs: 1,
        parsingMs: 1,
        totalMs: 4,
        inputTokens: 10,
        outputTokens: 5,
        costUsd: 0.001,
        fallback: false,
        cached: false,
        failed: false,
      })
      order += 1
    }
  }
  const recordedBenchmark: BenchmarkDocument = {
    cases,
    classifierIds: [baselineId, candidateId],
    provenance: {
      catalogVersion: '1',
      runtime: 'node-22',
      machineClass: 'local',
      date: '2026-01-01',
      classifiers: [
        {
          classifierId: baselineId,
          model: 'jev-1.13.0',
          provider: 'typesafe',
          requestProfileVersion: 'explicit-v1',
          sourceCommit: 'commit-1',
          pricingRevision: 'p1',
        },
        {
          classifierId: candidateId,
          model: 'jev-1.13.0',
          provider: 'typesafe',
          requestProfileVersion: 'explicit-v1',
          sourceCommit: 'commit-2',
          pricingRevision: 'p1',
        },
      ],
    },
    repeats: 3,
    runs,
  }
  const receipt = createBenchmarkReceipt(recordedBenchmark)
  const baselineQuestions: ClassifierQuestionDefinition[] = [
    {
      ...candidateQuestions[0]!,
      instructions: 'Baseline instructions',
    },
    ...candidateQuestions.slice(1),
  ]
  return {
    baseline: {
      answerSpaceVersion: '1',
      benchmarkClassifierId: baselineId,
      classifierId,
      evaluationSemantics: 'rubric-v1',
      questionRevision: 'rev-v1',
      questions: baselineQuestions,
      sourceRevision: 'commit-1',
    },
    candidate: {
      answerSpaceVersion: '1',
      benchmarkClassifierId: candidateId,
      classifierId,
      evaluationSemantics: 'rubric-v1',
      questionRevision,
      questions: candidateQuestions,
      sourceRevision: 'commit-2',
    },
    caseFamilies: [
      { caseId: 'c-dev', familyId: 'dev-fam', partition: 'development' },
      { caseId: 'c-hold', familyId: 'hold-fam', partition: 'holdout' },
    ],
    changedQuestionIds: [candidateQuestions[0]!.id],
    classifierId,
    corpusDigest: receipt.caseDigest,
    failingCaseIds: ['c-dev'],
    receipt,
    recordedBenchmark,
    receiptDigest: receipt.receiptDigest,
    schemaVersion: '1',
  }
}

describe('classifiers/validation', () => {
  it('validates the canonical classifier registry with zero errors', () => {
    assert.deepEqual(classifierRegistryErrors(), [])
    assert.doesNotThrow(() => validateClassifierRegistry())
    assert.deepEqual(
      classifierRegistryErrors({ registry: CLASSIFIER_REGISTRY }),
      [],
    )
  })

  it('reports registry completeness and duplicate entry errors', () => {
    const missing = makeFullRegistry().slice(1)
    assert.ok(
      classifierRegistryErrors({ registry: missing }).includes(
        'classifier registry does not contain each required classifier once',
      ),
    )

    const duplicate = [makeEntry('tone'), ...makeFullRegistry().slice(1)]
    assert.ok(
      classifierRegistryErrors({ registry: duplicate }).includes(
        'classifier registry does not contain each required classifier once',
      ),
    )
  })

  it('validates identity, policy, question, and corpus fields', () => {
    const badIdentity = makeFullRegistry('tone', {
      owner: '   ',
      consumers: [],
      questionRevision: 'INVALID!',
      answerSpaceVersion: '0',
      requestProfileVersion: 'unknown-profile',
      approvedModels: ['other-model'],
    })
    const identityErrs = classifierRegistryErrors({ registry: badIdentity })
    assert.ok(identityErrs.includes('tone has no owner or consumer'))
    assert.ok(identityErrs.includes('tone has an invalid version'))
    assert.ok(identityErrs.includes('tone has an unknown request profile'))
    assert.ok(
      identityErrs.includes('tone does not use the canonical model pin'),
    )

    const badPolicy = makeFullRegistry('tone', {
      fallback: '  ',
      thresholds: [{ name: '', value: 2 }],
      rolloutMode: 'auto' as ClassifierRegistryEntry['rolloutMode'],
    })
    const policyErrs = classifierRegistryErrors({ registry: badPolicy })
    assert.ok(policyErrs.includes('tone has no valid fallback or thresholds'))
    assert.ok(
      policyErrs.includes('tone has an action-authorizing rollout mode'),
    )

    const badCorpus = makeFullRegistry('tone', {
      labeledCorpus: {
        developmentFamily: 'same-fam',
        holdoutFamily: 'same-fam',
      },
    })
    assert.ok(
      classifierRegistryErrors({ registry: badCorpus }).includes(
        'tone overlaps development and holdout families',
      ),
    )
    assert.throws(
      () => validateClassifierRegistry({ registry: badCorpus }),
      /Classifier registry rejected\. Where: canonical classifier catalog\./u,
    )
  })

  it('validates all question and answer-space error branches', () => {
    const emptyQuestions = makeFullRegistry('tone', { questions: [] })
    assert.ok(
      classifierRegistryErrors({ registry: emptyQuestions }).includes(
        'tone has missing or duplicate stable questions',
      ),
    )

    const allInvalidQuestions: ClassifierQuestionDefinition[] = [
      {
        id: 'BadQuestionId',
        instructions: '  ',
        statePaths: [],
        answerSpace: {
          kind: 'choice',
          criteria: { only: 'one' },
        },
      },
      {
        id: 'BadQuestionId',
        instructions: 'ok',
        statePaths: [],
        answerSpace: {
          kind: 'score',
          levels: [{ label: 'BAD', score: Number.NaN, situation: ' ' }],
        },
      },
      {
        id: 'q_noul_bad',
        instructions: 'ok',
        statePaths: [],
        answerSpace: {
          kind: 'noul',
          criteria: { false: '', true: 'yes' },
        },
      },
      {
        id: 'q_gen_bad_ver',
        instructions: 'ok',
        statePaths: [],
        answerSpace: {
          kind: 'generated',
          primitive: 'choice',
          contractVersion: 'BAD!',
          criteria: { a: '1', b: '2' },
        },
      },
      {
        id: 'q_gen_bad_choice',
        instructions: 'ok',
        statePaths: [],
        answerSpace: {
          kind: 'generated',
          primitive: 'choice',
          contractVersion: 'v1',
          criteria: { BAD: ' ' },
        },
      },
      {
        id: 'q_gen_bad_score',
        instructions: 'ok',
        statePaths: [],
        answerSpace: {
          kind: 'generated',
          primitive: 'score',
          contractVersion: 'v1',
          levels: [
            { label: 'a', score: 0, situation: 'ok' },
            { label: 'b', score: 1, situation: '' },
          ],
        },
      },
      {
        id: 'q_gen_bad_noul',
        instructions: 'ok',
        statePaths: [],
        answerSpace: {
          kind: 'generated',
          primitive: 'noul',
          contractVersion: 'v1',
          criteria: { false: 'no', true: '   ' },
        },
      },
    ]

    const badQuestions = makeFullRegistry('tone', {
      questions: allInvalidQuestions,
    })
    const errs = classifierRegistryErrors({ registry: badQuestions })
    assert.ok(errs.includes('tone has missing or duplicate stable questions'))
    assert.ok(
      errs.includes(
        'tone: question BadQuestionId has an invalid fixed choice space',
      ),
    )
    assert.ok(
      errs.includes(
        'tone: question BadQuestionId has an invalid stable identifier',
      ),
    )
    assert.ok(
      errs.includes('tone: question BadQuestionId has empty instructions'),
    )
    assert.ok(
      errs.includes('tone: question BadQuestionId has invalid score levels'),
    )
    assert.ok(
      errs.includes('tone: question q_noul_bad has invalid noul criteria'),
    )
    assert.ok(
      errs.includes(
        'tone: question q_gen_bad_ver has an invalid generator contract',
      ),
    )
    assert.ok(
      errs.includes(
        'tone: question q_gen_bad_choice has an invalid generator contract',
      ),
    )
    assert.ok(
      errs.includes(
        'tone: question q_gen_bad_score has an invalid generator contract',
      ),
    )
    assert.ok(
      errs.includes(
        'tone: question q_gen_bad_noul has an invalid generator contract',
      ),
    )
    assert.ok(
      errs.includes('tone: question q_gen_bad_noul has invalid noul criteria'),
    )

    const validQuestions: ClassifierQuestionDefinition[] = [
      {
        id: 'q_score_ok',
        instructions: 'Score',
        statePaths: [],
        answerSpace: {
          kind: 'score',
          levels: [
            { label: 'low', score: 0, situation: 'low' },
            { label: 'high', score: 1, situation: 'high' },
          ],
        },
      },
      {
        id: 'q_noul_ok',
        instructions: 'Noul',
        statePaths: [],
        answerSpace: { kind: 'noul' },
      },
      {
        id: 'q_gen_score_ok',
        instructions: 'Gen score',
        statePaths: [],
        answerSpace: {
          kind: 'generated',
          primitive: 'score',
          contractVersion: 'v1',
          levels: [
            { label: 'low', score: 0, situation: 'low' },
            { label: 'high', score: 1, situation: 'high' },
          ],
        },
      },
      {
        id: 'q_gen_noul_ok',
        instructions: 'Gen noul',
        statePaths: [],
        answerSpace: {
          kind: 'generated',
          primitive: 'noul',
          contractVersion: 'v1',
          criteria: { false: 'no', true: 'yes' },
        },
      },
    ]
    assert.deepEqual(
      classifierRegistryErrors({
        registry: makeFullRegistry('tone', { questions: validQuestions }),
      }),
      [],
    )
  })

  it('validates promotion metadata including valid, mismatched, and malformed promotions', () => {
    const questions: ClassifierQuestionDefinition[] = [
      {
        id: 'q_default',
        instructions: 'Updated instructions',
        statePaths: ['input'],
        answerSpace: {
          kind: 'choice',
          criteria: { alpha: 'first', beta: 'second' },
        },
      },
    ]
    const validEvidence = makePromotionEvidence('tone', questions, 'rev-v2')

    const validPromoted = makeFullRegistry('tone', {
      questionRevision: 'rev-v2',
      questions,
      promotion: {
        status: 'promoted',
        evidence: validEvidence,
      },
    })
    assert.deepEqual(classifierRegistryErrors({ registry: validPromoted }), [])

    const crossClassifierPromoted = makeFullRegistry('tone', {
      questionRevision: 'rev-v2',
      questions,
    }).map(entry =>
      entry.id === 'pr-review'
        ? {
            ...entry,
            promotion: {
              status: 'promoted' as const,
              evidence: validEvidence,
            },
          }
        : entry,
    )
    assert.ok(
      classifierRegistryErrors({ registry: crossClassifierPromoted }).includes(
        'pr-review promotion carries evidence for tone',
      ),
    )

    const malformedPromotionNull = makeFullRegistry('tone', {
      promotion: null as unknown as ClassifierRegistryEntry['promotion'],
    })
    assert.ok(
      classifierRegistryErrors({ registry: malformedPromotionNull }).includes(
        'tone has malformed promotion metadata',
      ),
    )

    const malformedPromotionStatus = makeFullRegistry('tone', {
      promotion: {
        status: 'pending' as 'promoted',
        evidence: validEvidence,
      },
    })
    assert.ok(
      classifierRegistryErrors({ registry: malformedPromotionStatus }).includes(
        'tone has malformed promotion metadata',
      ),
    )

    const invalidPromotionEvidence = makeFullRegistry('tone', {
      promotion: {
        status: 'promoted',
        evidence: {} as ClassifierRevisionEvidence,
      },
    })
    const invalidErrs = classifierRegistryErrors({
      registry: invalidPromotionEvidence,
    })
    assert.ok(
      invalidErrs.some(err =>
        err.startsWith('tone has invalid promotion evidence: '),
      ),
    )
  })
})
