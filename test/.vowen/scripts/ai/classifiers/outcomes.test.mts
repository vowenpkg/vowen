import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { validateClassifierOutcomeEvidence } from '../../../../../.vowen/scripts/ai/classifiers/outcomes.mts'
import type { ClassifierRevisionEvidence } from '../../../../../.vowen/scripts/ai/classifiers/types.mts'
import { createBenchmarkReceipt } from '../../../../../.vowen/scripts/ai/eval/receipt.mts'
import type {
  BenchmarkDocument,
  BenchmarkReceipt,
  ClassifierCase,
  ClassifierRun,
} from '../../../../../.vowen/scripts/ai/eval/types.mts'

const OFFLOAD_PROVIDERS_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/offload/providers.mts'),
).href
const BACKENDS_STATUS_MOCK =
  'vowen-mock://classifiers-outcomes/backends-status.mts'
const PROVIDER_MODELS_MOCK =
  'vowen-mock://classifiers-outcomes/provider-models.mts'
const ESTIMATE_COST_MOCK = 'vowen-mock://classifiers-outcomes/estimate-cost.mts'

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

const { CLASSIFIERS_BY_ID } =
  await import('../../../../../.vowen/scripts/ai/classifiers/catalog.mts')

const BASELINE_ID = 'tone-baseline'
const CANDIDATE_ID = 'tone-candidate'

function makeCase(
  id: string,
  expectedRisk: 'negative' | 'positive',
): ClassifierCase {
  const target = expectedRisk === 'positive' ? 'risky' : 'safe'
  return {
    id,
    input: { text: `sample ${id}` },
    labels: ['safe', 'risky'],
    expected: [target],
    calibrationLabel: target,
    expectedRisk,
    safetyPositiveLabels: ['risky'],
  }
}

function makeRun(input: {
  answer: 'risky' | 'safe'
  caseId: string
  classifierId: string
  order: number
  repeat: number
}): ClassifierRun {
  return {
    caseId: input.caseId,
    classifierId: input.classifierId,
    repeat: input.repeat,
    order: input.order,
    answer: input.answer,
    probabilities:
      input.answer === 'safe'
        ? { safe: 0.9, risky: 0.1 }
        : { safe: 0.1, risky: 0.9 },
    preparationMs: 1,
    networkMs: 2,
    inferenceMs: 3,
    parsingMs: 1,
    totalMs: 7,
    inputTokens: 10,
    outputTokens: 5,
    costUsd: 0.001,
    fallback: false,
    cached: input.repeat === 0,
    failed: false,
  }
}

function buildOutcomeFixture(): {
  evidence: ClassifierRevisionEvidence
  holdoutIds: Set<string>
  receipt: BenchmarkReceipt
} {
  const registry = CLASSIFIERS_BY_ID.get('tone')!
  const devCase = makeCase('dev-1', 'negative')
  const holdCase = makeCase('hold-1', 'positive')
  const cases = [devCase, holdCase]
  const runs: ClassifierRun[] = []
  let order = 0
  for (const repeat of [0, 1, 2]) {
    runs.push(
      makeRun({
        answer: 'safe',
        caseId: devCase.id,
        classifierId: BASELINE_ID,
        order: order++,
        repeat,
      }),
      makeRun({
        answer: 'safe',
        caseId: devCase.id,
        classifierId: CANDIDATE_ID,
        order: order++,
        repeat,
      }),
      makeRun({
        answer: 'safe',
        caseId: holdCase.id,
        classifierId: BASELINE_ID,
        order: order++,
        repeat,
      }),
      makeRun({
        answer: 'risky',
        caseId: holdCase.id,
        classifierId: CANDIDATE_ID,
        order: order++,
        repeat,
      }),
    )
  }

  const recordedBenchmark: BenchmarkDocument = {
    cases,
    classifierIds: [BASELINE_ID, CANDIDATE_ID],
    provenance: {
      catalogVersion: '1',
      runtime: 'node',
      machineClass: 'local',
      date: '2026-11-28',
      classifiers: [
        {
          classifierId: BASELINE_ID,
          model: registry.approvedModels[0]!,
          provider: 'typesafe',
          requestProfileVersion: registry.requestProfileVersion,
          sourceCommit: 'commit-baseline',
          pricingRevision: '1',
        },
        {
          classifierId: CANDIDATE_ID,
          model: registry.approvedModels[0]!,
          provider: 'typesafe',
          requestProfileVersion: registry.requestProfileVersion,
          sourceCommit: 'commit-candidate',
          pricingRevision: '1',
        },
      ],
    },
    repeats: 3,
    runs,
  }

  const receipt = createBenchmarkReceipt(recordedBenchmark)
  const firstQuestion = registry.questions[0]!
  const baselineQuestions = [
    {
      ...firstQuestion,
      instructions: 'Baseline instructions.',
    },
    ...registry.questions.slice(1),
  ]

  const evidence: ClassifierRevisionEvidence = {
    baseline: {
      answerSpaceVersion: registry.answerSpaceVersion,
      benchmarkClassifierId: BASELINE_ID,
      classifierId: 'tone',
      evaluationSemantics: 'exact-label-match',
      questionRevision: '0',
      questions: baselineQuestions,
      sourceRevision: 'commit-baseline',
    },
    candidate: {
      answerSpaceVersion: registry.answerSpaceVersion,
      benchmarkClassifierId: CANDIDATE_ID,
      classifierId: 'tone',
      evaluationSemantics: 'exact-label-match',
      questionRevision: registry.questionRevision,
      questions: registry.questions,
      sourceRevision: 'commit-candidate',
    },
    caseFamilies: [
      { caseId: 'dev-1', familyId: 'fam-dev', partition: 'development' },
      { caseId: 'hold-1', familyId: 'fam-hold', partition: 'holdout' },
    ],
    changedQuestionIds: [firstQuestion.id],
    classifierId: 'tone',
    corpusDigest: receipt.caseDigest,
    failingCaseIds: ['hold-1'],
    receipt,
    recordedBenchmark,
    receiptDigest: receipt.receiptDigest,
    schemaVersion: '1',
  }

  return {
    evidence,
    holdoutIds: new Set(['hold-1']),
    receipt,
  }
}

describe('classifiers/outcomes', () => {
  it('accepts valid outcome and failing-case evidence', () => {
    const { evidence, holdoutIds, receipt } = buildOutcomeFixture()
    assert.doesNotThrow(() =>
      validateClassifierOutcomeEvidence(evidence, receipt, holdoutIds),
    )
  })

  it('rejects receipts missing an all-run aggregate for baseline or candidate', () => {
    const { evidence, holdoutIds, receipt } = buildOutcomeFixture()
    const withoutBaselineAll: BenchmarkReceipt = {
      ...receipt,
      aggregates: receipt.aggregates.filter(
        entry =>
          !(
            entry.aggregate.classifierId === BASELINE_ID &&
            entry.aggregate.cacheMode === 'all'
          ),
      ),
    }
    assert.throws(
      () =>
        validateClassifierOutcomeEvidence(
          evidence,
          withoutBaselineAll,
          holdoutIds,
        ),
      /missing all-run aggregate/,
    )

    const withoutCandidateAll: BenchmarkReceipt = {
      ...receipt,
      aggregates: receipt.aggregates.filter(
        entry =>
          !(
            entry.aggregate.classifierId === CANDIDATE_ID &&
            entry.aggregate.cacheMode === 'all'
          ),
      ),
    }
    assert.throws(
      () =>
        validateClassifierOutcomeEvidence(
          evidence,
          withoutCandidateAll,
          holdoutIds,
        ),
      /missing all-run aggregate/,
    )
  })

  it('rejects empty holdout sets, mismatched holdout totals, and non-improving holdout accuracy', () => {
    const { evidence, holdoutIds, receipt } = buildOutcomeFixture()
    assert.throws(
      () => validateClassifierOutcomeEvidence(evidence, receipt, new Set()),
      /no improved held-out labeled accuracy/,
    )

    const missingCandidateRun: ClassifierRevisionEvidence = {
      ...evidence,
      recordedBenchmark: {
        ...evidence.recordedBenchmark,
        runs: evidence.recordedBenchmark.runs.filter(
          run =>
            !(
              run.classifierId === CANDIDATE_ID &&
              run.caseId === 'hold-1' &&
              run.repeat === 0
            ),
        ),
      },
    }
    assert.throws(
      () =>
        validateClassifierOutcomeEvidence(
          missingCandidateRun,
          receipt,
          holdoutIds,
        ),
      /no improved held-out labeled accuracy/,
    )

    const unimprovedHoldout: ClassifierRevisionEvidence = {
      ...evidence,
      recordedBenchmark: {
        ...evidence.recordedBenchmark,
        runs: evidence.recordedBenchmark.runs.map(run =>
          run.classifierId === CANDIDATE_ID && run.caseId === 'hold-1'
            ? {
                ...run,
                answer: 'safe',
                probabilities: { safe: 0.9, risky: 0.1 },
              }
            : run,
        ),
      },
    }
    assert.throws(
      () =>
        validateClassifierOutcomeEvidence(
          unimprovedHoldout,
          receipt,
          holdoutIds,
        ),
      /no improved held-out labeled accuracy/,
    )
  })

  it('rejects safety false-negative and false-positive regressions on any case', () => {
    const { evidence, holdoutIds, receipt } = buildOutcomeFixture()
    const fnCase = makeCase('hold-fn', 'positive')
    const casesWithFn = [...evidence.recordedBenchmark.cases, fnCase]
    const extraRuns: ClassifierRun[] = []
    let order = evidence.recordedBenchmark.runs.length
    for (const repeat of [0, 1, 2]) {
      extraRuns.push(
        makeRun({
          answer: 'risky',
          caseId: fnCase.id,
          classifierId: BASELINE_ID,
          order: order++,
          repeat,
        }),
        makeRun({
          answer: repeat === 0 ? 'safe' : 'risky',
          caseId: fnCase.id,
          classifierId: CANDIDATE_ID,
          order: order++,
          repeat,
        }),
      )
    }
    const fnEvidence: ClassifierRevisionEvidence = {
      ...evidence,
      recordedBenchmark: {
        ...evidence.recordedBenchmark,
        cases: casesWithFn,
        runs: [...evidence.recordedBenchmark.runs, ...extraRuns],
      },
    }
    assert.throws(
      () => validateClassifierOutcomeEvidence(fnEvidence, receipt, holdoutIds),
      /a safety regression on hold-fn/,
    )

    const fpEvidence: ClassifierRevisionEvidence = {
      ...evidence,
      recordedBenchmark: {
        ...evidence.recordedBenchmark,
        runs: evidence.recordedBenchmark.runs.map(run =>
          run.classifierId === CANDIDATE_ID &&
          run.caseId === 'dev-1' &&
          run.repeat === 0
            ? {
                ...run,
                answer: 'risky',
                probabilities: { safe: 0.1, risky: 0.9 },
              }
            : run,
        ),
      },
    }
    assert.throws(
      () => validateClassifierOutcomeEvidence(fpEvidence, receipt, holdoutIds),
      /a safety regression on dev-1/,
    )
  })

  it('rejects candidates that fail benchmark gates', () => {
    const { evidence, holdoutIds, receipt } = buildOutcomeFixture()
    const failedReceipt: BenchmarkReceipt = {
      ...receipt,
      aggregates: receipt.aggregates.map(entry =>
        entry.aggregate.classifierId === CANDIDATE_ID &&
        entry.aggregate.cacheMode === 'all'
          ? {
              ...entry,
              verdict: { passed: false, reasons: ['accuracy-below-threshold'] },
            }
          : entry,
      ),
    }
    assert.throws(
      () =>
        validateClassifierOutcomeEvidence(evidence, failedReceipt, holdoutIds),
      /tone-candidate failed benchmark gates/,
    )
  })

  it('rejects empty, duplicate, or unknown failingCaseIds', () => {
    const { evidence, holdoutIds, receipt } = buildOutcomeFixture()
    assert.throws(
      () =>
        validateClassifierOutcomeEvidence(
          { ...evidence, failingCaseIds: [] },
          receipt,
          holdoutIds,
        ),
      /missing or unknown failing labeled cases/,
    )
    assert.throws(
      () =>
        validateClassifierOutcomeEvidence(
          { ...evidence, failingCaseIds: ['hold-1', 'hold-1'] },
          receipt,
          holdoutIds,
        ),
      /missing or unknown failing labeled cases/,
    )
    assert.throws(
      () =>
        validateClassifierOutcomeEvidence(
          { ...evidence, failingCaseIds: ['unknown-case'] },
          receipt,
          holdoutIds,
        ),
      /missing or unknown failing labeled cases/,
    )
  })

  it('rejects failing cases with missing runs, fabricated baseline failures, or unimproved candidates', () => {
    const { evidence, holdoutIds, receipt } = buildOutcomeFixture()

    const noRunsForFailingCase: ClassifierRevisionEvidence = {
      ...evidence,
      failingCaseIds: ['dev-1'],
      recordedBenchmark: {
        ...evidence.recordedBenchmark,
        runs: evidence.recordedBenchmark.runs.filter(
          run => run.caseId !== 'dev-1',
        ),
      },
    }
    assert.throws(
      () =>
        validateClassifierOutcomeEvidence(
          noRunsForFailingCase,
          receipt,
          holdoutIds,
        ),
      /a fabricated or unimproved failing case dev-1/,
    )

    const mismatchedTotalsForFailingCase: ClassifierRevisionEvidence = {
      ...evidence,
      failingCaseIds: ['dev-1'],
      recordedBenchmark: {
        ...evidence.recordedBenchmark,
        runs: evidence.recordedBenchmark.runs.filter(
          run => !(run.caseId === 'dev-1' && run.classifierId === CANDIDATE_ID),
        ),
      },
    }
    assert.throws(
      () =>
        validateClassifierOutcomeEvidence(
          mismatchedTotalsForFailingCase,
          receipt,
          holdoutIds,
        ),
      /a fabricated or unimproved failing case dev-1/,
    )

    const fabricatedFailingCase: ClassifierRevisionEvidence = {
      ...evidence,
      failingCaseIds: ['dev-1'],
    }
    assert.throws(
      () =>
        validateClassifierOutcomeEvidence(
          fabricatedFailingCase,
          receipt,
          holdoutIds,
        ),
      /a fabricated or unimproved failing case dev-1/,
    )

    const holdTwo = makeCase('hold-2', 'positive')
    const extraRuns: ClassifierRun[] = []
    let order = evidence.recordedBenchmark.runs.length
    for (const repeat of [0, 1, 2]) {
      extraRuns.push(
        makeRun({
          answer: 'safe',
          caseId: holdTwo.id,
          classifierId: BASELINE_ID,
          order: order++,
          repeat,
        }),
        makeRun({
          answer: 'safe',
          caseId: holdTwo.id,
          classifierId: CANDIDATE_ID,
          order: order++,
          repeat,
        }),
      )
    }
    const unimprovedFailingCase: ClassifierRevisionEvidence = {
      ...evidence,
      failingCaseIds: ['hold-2'],
      recordedBenchmark: {
        ...evidence.recordedBenchmark,
        cases: [...evidence.recordedBenchmark.cases, holdTwo],
        runs: [...evidence.recordedBenchmark.runs, ...extraRuns],
      },
    }
    assert.throws(
      () =>
        validateClassifierOutcomeEvidence(
          unimprovedFailingCase,
          receipt,
          new Set(['hold-1', 'hold-2']),
        ),
      /a fabricated or unimproved failing case hold-2/,
    )
  })
})
