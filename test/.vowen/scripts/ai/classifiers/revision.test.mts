import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { validateClassifierRevision } from '../../../../../.vowen/scripts/ai/classifiers/revision.mts'
import type {
  ClassifierQuestionDefinition,
  ClassifierRegistryEntry,
  ClassifierRevisionEvidence,
} from '../../../../../.vowen/scripts/ai/classifiers/types.mts'
import { createBenchmarkReceipt } from '../../../../../.vowen/scripts/ai/eval/receipt.mts'
import type {
  BenchmarkDocument,
  ClassifierCase,
  ClassifierRun,
} from '../../../../../.vowen/scripts/ai/eval/types.mts'

function makeCase(id: string): ClassifierCase {
  return {
    id,
    input: { text: id },
    labels: ['keep', 'drop'],
    expected: ['keep'],
    calibrationLabel: 'keep',
    expectedRisk: 'negative',
    safetyPositiveLabels: ['drop'],
  }
}

function makeRun(
  classifierId: string,
  caseId: string,
  repeat: number,
  order: number,
  answer: 'drop' | 'keep',
): ClassifierRun {
  return {
    caseId,
    classifierId,
    repeat,
    order,
    answer,
    probabilities:
      answer === 'keep' ? { keep: 0.95, drop: 0.05 } : { keep: 0.1, drop: 0.9 },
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
  }
}

function baseQuestions(): ClassifierQuestionDefinition[] {
  return [
    {
      id: 'q_one',
      instructions: 'Baseline instruction one',
      statePaths: ['state.one'],
      answerSpace: {
        kind: 'choice',
        criteria: { keep: 'retain', drop: 'discard' },
      },
    },
    {
      id: 'q_two',
      instructions: 'Baseline instruction two',
      statePaths: ['state.two'],
      answerSpace: {
        kind: 'noul',
        criteria: { false: 'no', true: 'yes' },
      },
    },
    {
      id: 'q_three',
      instructions: 'Baseline instruction three',
      statePaths: ['state.three'],
      answerSpace: { kind: 'noul' },
    },
  ]
}

interface BuildFixtureOptions {
  readonly baselineAnswerSpaceVersion?: string
  readonly baselineBenchmarkId?: string
  readonly baselineClassifierId?: ClassifierRegistryEntry['id']
  readonly baselineQuestionRevision?: string
  readonly baselineQuestions?: ClassifierQuestionDefinition[]
  readonly baselineSemantics?: string
  readonly baselineSourceRevision?: string
  readonly candidateAnswerSpaceVersion?: string
  readonly candidateBenchmarkId?: string
  readonly candidateClassifierId?: ClassifierRegistryEntry['id']
  readonly candidateQuestionRevision?: string
  readonly candidateQuestions?: ClassifierQuestionDefinition[]
  readonly candidateSemantics?: string
  readonly changedQuestionIds?: string[]
  readonly extraBenchmarkClassifier?: boolean
  readonly extraRegistryQuestions?: ClassifierQuestionDefinition[]
  readonly model?: string
  readonly provider?: string
  readonly registryAnswerSpaceVersion?: string
  readonly registryQuestionRevision?: string
  readonly registryRolloutMode?: ClassifierRegistryEntry['rolloutMode']
  readonly requestProfileVersion?: string
  readonly sourceCommitInProvenance?: string
}

function defaultCandidateQuestions(): ClassifierQuestionDefinition[] {
  const questions = baseQuestions()
  questions[0] = {
    ...questions[0]!,
    instructions: 'Candidate refined instruction one',
  }
  return questions
}

function buildRecordedBenchmark(
  baselineId: string,
  candidateId: string,
  options: BuildFixtureOptions,
): BenchmarkDocument {
  const cases = [makeCase('case-dev'), makeCase('case-hold')]
  const classifierIds = options.extraBenchmarkClassifier
    ? [baselineId, candidateId, 'compaction-third']
    : [baselineId, candidateId]
  const runs: ClassifierRun[] = []
  let order = 0
  for (let repeat = 0; repeat < 3; repeat += 1) {
    for (const testCase of cases) {
      for (const [index, id] of classifierIds.entries()) {
        runs.push(
          makeRun(
            id,
            testCase.id,
            repeat,
            order,
            index === 0 ? 'drop' : 'keep',
          ),
        )
        order += 1
      }
    }
  }
  const model = options.model ?? 'jev-1.13.0'
  const provider = options.provider ?? 'typesafe'
  const requestProfileVersion = options.requestProfileVersion ?? 'compaction-v1'
  const classifiers = classifierIds.map((id, index) => ({
    classifierId: id,
    model,
    provider,
    requestProfileVersion,
    sourceCommit:
      index === 0
        ? (options.sourceCommitInProvenance ?? 'rev-base')
        : index === 1
          ? 'rev-cand'
          : 'rev-third',
    pricingRevision: 'p1',
  }))
  return {
    cases,
    classifierIds,
    provenance: {
      catalogVersion: '1',
      runtime: 'node-22',
      machineClass: 'local',
      date: '2026-01-01',
      classifiers,
    },
    repeats: 3,
    runs,
  }
}

function buildBaselineSnapshot(
  baselineId: string,
  options: BuildFixtureOptions,
): ClassifierRevisionEvidence['baseline'] {
  return {
    answerSpaceVersion: options.baselineAnswerSpaceVersion ?? '1',
    benchmarkClassifierId: baselineId,
    classifierId: options.baselineClassifierId ?? 'compaction',
    evaluationSemantics: options.baselineSemantics ?? 'rubric-v1',
    questionRevision: options.baselineQuestionRevision ?? 'compaction-v1',
    questions: options.baselineQuestions ?? baseQuestions(),
    sourceRevision: options.baselineSourceRevision ?? 'rev-base',
  }
}

function buildCandidateSnapshot(
  candidateId: string,
  candidateQuestions: ClassifierQuestionDefinition[],
  options: BuildFixtureOptions,
): ClassifierRevisionEvidence['candidate'] {
  return {
    answerSpaceVersion: options.candidateAnswerSpaceVersion ?? '1',
    benchmarkClassifierId: candidateId,
    classifierId: options.candidateClassifierId ?? 'compaction',
    evaluationSemantics: options.candidateSemantics ?? 'rubric-v1',
    questionRevision: options.candidateQuestionRevision ?? 'compaction-v2',
    questions: candidateQuestions,
    sourceRevision: 'rev-cand',
  }
}

function buildRegistryEntry(
  candidateQuestions: ClassifierQuestionDefinition[],
  options: BuildFixtureOptions,
): ClassifierRegistryEntry {
  return {
    answerSpaceVersion: options.registryAnswerSpaceVersion ?? '1',
    approvedModels: ['jev-1.13.0'],
    consumers: ['ai-balancer compaction'],
    fallback: 'preserve original',
    id: 'compaction',
    labeledCorpus: {
      developmentFamily: 'dev-fam',
      holdoutFamily: 'hold-fam',
    },
    owner: 'ai-balancer',
    questionRevision: options.registryQuestionRevision ?? 'compaction-v2',
    questions: options.extraRegistryQuestions ?? candidateQuestions,
    requestProfileVersion: 'compaction-v1',
    rolloutMode: options.registryRolloutMode ?? 'shadow',
    thresholds: [{ name: 'retain', value: 0.5 }],
  }
}

function buildFixture(options: BuildFixtureOptions = {}): {
  evidence: ClassifierRevisionEvidence
  registryById: Map<string, ClassifierRegistryEntry>
} {
  const baselineId = options.baselineBenchmarkId ?? 'compaction-baseline'
  const candidateId = options.candidateBenchmarkId ?? 'compaction-candidate'
  const recordedBenchmark = buildRecordedBenchmark(
    baselineId,
    candidateId,
    options,
  )
  const receipt = createBenchmarkReceipt(recordedBenchmark)
  const candidateQuestions =
    options.candidateQuestions ?? defaultCandidateQuestions()

  const evidence: ClassifierRevisionEvidence = {
    baseline: buildBaselineSnapshot(baselineId, options),
    candidate: buildCandidateSnapshot(candidateId, candidateQuestions, options),
    caseFamilies: [
      { caseId: 'case-dev', familyId: 'dev-fam', partition: 'development' },
      { caseId: 'case-hold', familyId: 'hold-fam', partition: 'holdout' },
    ],
    changedQuestionIds: options.changedQuestionIds ?? ['q_one'],
    classifierId: 'compaction',
    corpusDigest: receipt.caseDigest,
    failingCaseIds: ['case-dev'],
    receipt,
    recordedBenchmark,
    receiptDigest: receipt.receiptDigest,
    schemaVersion: '1',
  }

  const registryEntry = buildRegistryEntry(candidateQuestions, options)
  return {
    evidence,
    registryById: new Map([[registryEntry.id, registryEntry]]),
  }
}

describe('classifiers/revision', () => {
  it('approves valid promotion evidence for instruction-only changes', () => {
    const { evidence, registryById } = buildFixture({
      baselineQuestionRevision: '1',
      candidateQuestionRevision: '2',
      registryQuestionRevision: '2',
      registryRolloutMode: 'report-only',
    })
    const verdict = validateClassifierRevision(evidence, registryById)
    assert.deepEqual(verdict, {
      changedQuestionIds: ['q_one'],
      classifierId: 'compaction',
      receiptDigest: evidence.receiptDigest,
      rolloutMode: 'report-only',
      status: 'approved',
    })
  })

  it('approves two changed questions including answer-space drift with version bump and underscore revision', () => {
    const candidateQuestions = baseQuestions()
    candidateQuestions[0] = {
      ...candidateQuestions[0]!,
      answerSpace: {
        kind: 'choice',
        criteria: { keep: 'retain safely', drop: 'discard safely' },
      },
    }
    candidateQuestions[1] = {
      ...candidateQuestions[1]!,
      instructions: 'Updated two',
    }
    const { evidence, registryById } = buildFixture({
      baselineQuestionRevision: 'compaction_v1',
      candidateQuestionRevision: 'compaction_v2',
      registryQuestionRevision: 'compaction_v2',
      baselineAnswerSpaceVersion: '1',
      candidateAnswerSpaceVersion: '2',
      registryAnswerSpaceVersion: '2',
      candidateQuestions,
      changedQuestionIds: ['q_two', 'q_one'],
    })
    const verdict = validateClassifierRevision(evidence, registryById)
    assert.deepEqual(verdict.changedQuestionIds, ['q_one', 'q_two'])
    assert.equal(verdict.status, 'approved')
  })

  it('rejects forged or stale benchmark receipts and digests', () => {
    const { evidence, registryById } = buildFixture()

    const badReceiptDigest = {
      ...evidence,
      receiptDigest: 'a'.repeat(64),
    }
    assert.throws(
      () => validateClassifierRevision(badReceiptDigest, registryById),
      /Saw: a forged or stale benchmark receipt\./u,
    )

    const badEmbeddedReceiptDigest = {
      ...evidence,
      receipt: { ...evidence.receipt, receiptDigest: 'b'.repeat(64) },
    }
    assert.throws(
      () => validateClassifierRevision(badEmbeddedReceiptDigest, registryById),
      /Saw: a forged or stale benchmark receipt\./u,
    )

    const badCorpusDigest = {
      ...evidence,
      corpusDigest: 'c'.repeat(64),
    }
    assert.throws(
      () => validateClassifierRevision(badCorpusDigest, registryById),
      /Saw: a forged or stale benchmark receipt\./u,
    )

    const staleReceiptContents = {
      ...evidence,
      receipt: {
        ...evidence.receipt,
        brierDefinition: 'tampered',
      },
    }
    assert.throws(
      () => validateClassifierRevision(staleReceiptContents, registryById),
      /Saw: a forged or stale benchmark receipt\./u,
    )
  })

  it('rejects duplicate question ids and invalid changed-question counts or lists', () => {
    const dupBaseline = baseQuestions()
    dupBaseline[1] = { ...dupBaseline[1]!, id: 'q_one' }
    const dupFixture = buildFixture({ baselineQuestions: dupBaseline })
    assert.throws(
      () =>
        validateClassifierRevision(
          dupFixture.evidence,
          dupFixture.registryById,
        ),
      /Saw: missing or duplicate question identifiers\./u,
    )

    const noChange = buildFixture({ candidateQuestions: baseQuestions() })
    assert.throws(
      () =>
        validateClassifierRevision(noChange.evidence, noChange.registryById),
      /Saw: 0\. Wanted: one or two changed questions\./u,
    )

    const threeChanged = baseQuestions().map((q, index) => ({
      ...q,
      instructions: `Changed ${String(index)}`,
    }))
    const tooMany = buildFixture({ candidateQuestions: threeChanged })
    assert.throws(
      () => validateClassifierRevision(tooMany.evidence, tooMany.registryById),
      /Saw: 3\. Wanted: one or two changed questions\./u,
    )

    const wrongChangedList = buildFixture({ changedQuestionIds: ['q_two'] })
    assert.throws(
      () =>
        validateClassifierRevision(
          wrongChangedList.evidence,
          wrongChangedList.registryById,
        ),
      /Saw: an inaccurate changed-question list\./u,
    )
  })

  it('rejects invalid answer-space versions, missing revision increases, and version drift mismatches', () => {
    const unsafeAnswerSpaceVersion = buildFixture({
      candidateAnswerSpaceVersion: '99999999999999999999',
      registryAnswerSpaceVersion: '99999999999999999999',
    })
    assert.throws(
      () =>
        validateClassifierRevision(
          unsafeAnswerSpaceVersion.evidence,
          unsafeAnswerSpaceVersion.registryById,
        ),
      /Saw: an invalid answer-space version\./u,
    )

    const nonNumericQuestionRev = buildFixture({
      candidateQuestionRevision: 'compaction-alpha',
      registryQuestionRevision: 'compaction-alpha',
    })
    assert.throws(
      () =>
        validateClassifierRevision(
          nonNumericQuestionRev.evidence,
          nonNumericQuestionRev.registryById,
        ),
      /Saw: a changed question without a revision increase\./u,
    )

    const equalQuestionRev = buildFixture({
      baselineQuestionRevision: 'compaction-v2',
      candidateQuestionRevision: 'compaction-v2',
      registryQuestionRevision: 'compaction-v2',
    })
    assert.throws(
      () =>
        validateClassifierRevision(
          equalQuestionRev.evidence,
          equalQuestionRev.registryById,
        ),
      /Saw: a changed question without a revision increase\./u,
    )

    const driftedQuestions = baseQuestions()
    driftedQuestions[0] = {
      ...driftedQuestions[0]!,
      answerSpace: {
        kind: 'choice',
        criteria: { keep: 'new keep', drop: 'new drop' },
      },
    }
    const driftWithoutBump = buildFixture({
      candidateQuestions: driftedQuestions,
      baselineAnswerSpaceVersion: '1',
      candidateAnswerSpaceVersion: '1',
    })
    assert.throws(
      () =>
        validateClassifierRevision(
          driftWithoutBump.evidence,
          driftWithoutBump.registryById,
        ),
      /Saw: answer-space drift without a version increase\./u,
    )

    const bumpWithoutDrift = buildFixture({
      baselineAnswerSpaceVersion: '1',
      candidateAnswerSpaceVersion: '2',
      registryAnswerSpaceVersion: '2',
    })
    assert.throws(
      () =>
        validateClassifierRevision(
          bumpWithoutDrift.evidence,
          bumpWithoutDrift.registryById,
        ),
      /Saw: an answer-space bump without answer-space drift\./u,
    )
  })

  it('rejects incomplete, duplicate, empty, or overlapping case-family partitions', () => {
    const { evidence, registryById } = buildFixture()

    const whitespaceFamily = {
      ...evidence,
      caseFamilies: [
        {
          caseId: 'case-dev',
          familyId: '   ',
          partition: 'development' as const,
        },
        {
          caseId: 'case-hold',
          familyId: 'hold-fam',
          partition: 'holdout' as const,
        },
      ],
    }
    assert.throws(
      () => validateClassifierRevision(whitespaceFamily, registryById),
      /Saw: an incomplete or duplicate case-family map\./u,
    )

    const missingCase = {
      ...evidence,
      caseFamilies: [
        {
          caseId: 'case-dev',
          familyId: 'dev-fam',
          partition: 'development' as const,
        },
        {
          caseId: 'case-other',
          familyId: 'hold-fam',
          partition: 'holdout' as const,
        },
      ],
    }
    assert.throws(
      () => validateClassifierRevision(missingCase, registryById),
      /Saw: an incomplete or duplicate case-family map\./u,
    )

    const allHoldout = {
      ...evidence,
      caseFamilies: [
        {
          caseId: 'case-dev',
          familyId: 'hold-1',
          partition: 'holdout' as const,
        },
        {
          caseId: 'case-hold',
          familyId: 'hold-2',
          partition: 'holdout' as const,
        },
      ],
    }
    assert.throws(
      () => validateClassifierRevision(allHoldout, registryById),
      /Saw: overlapping or empty development and holdout families\./u,
    )

    const overlappingFamilies = {
      ...evidence,
      caseFamilies: [
        {
          caseId: 'case-dev',
          familyId: 'shared-fam',
          partition: 'development' as const,
        },
        {
          caseId: 'case-hold',
          familyId: 'shared-fam',
          partition: 'holdout' as const,
        },
      ],
    }
    assert.throws(
      () => validateClassifierRevision(overlappingFamilies, registryById),
      /Saw: overlapping or empty development and holdout families\./u,
    )
  })

  it('rejects registry, semantics, benchmark identity, comparison set, and provenance mismatches', () => {
    const base = buildFixture()
    assert.throws(
      () => validateClassifierRevision(base.evidence, new Map()),
      /Saw: an unknown classifier\./u,
    )

    const mismatchedCandidateSnapshot = buildFixture({
      extraRegistryQuestions: baseQuestions(),
    })
    assert.throws(
      () =>
        validateClassifierRevision(
          mismatchedCandidateSnapshot.evidence,
          mismatchedCandidateSnapshot.registryById,
        ),
      /Saw: revision metadata that does not match the registry\./u,
    )

    const mismatchedBaselineClassifier = buildFixture({
      baselineClassifierId: 'tone',
    })
    assert.throws(
      () =>
        validateClassifierRevision(
          mismatchedBaselineClassifier.evidence,
          mismatchedBaselineClassifier.registryById,
        ),
      /Saw: revision metadata that does not match the registry\./u,
    )

    const semanticsMismatch = buildFixture({
      baselineSemantics: 'rubric-v1',
      candidateSemantics: 'rubric-v2',
    })
    assert.throws(
      () =>
        validateClassifierRevision(
          semanticsMismatch.evidence,
          semanticsMismatch.registryById,
        ),
      /Saw: changed evaluation semantics\./u,
    )

    const sameBenchmarkId = buildFixture()
    const sameIdEvidence: ClassifierRevisionEvidence = {
      ...sameBenchmarkId.evidence,
      candidate: {
        ...sameBenchmarkId.evidence.candidate,
        benchmarkClassifierId:
          sameBenchmarkId.evidence.baseline.benchmarkClassifierId,
      },
    }
    assert.throws(
      () =>
        validateClassifierRevision(
          sameIdEvidence,
          sameBenchmarkId.registryById,
        ),
      /Saw: one benchmark identity for both revisions\./u,
    )

    const extraClassifier = buildFixture({ extraBenchmarkClassifier: true })
    assert.throws(
      () =>
        validateClassifierRevision(
          extraClassifier.evidence,
          extraClassifier.registryById,
        ),
      /Saw: different or extra comparison classifiers\./u,
    )

    const wrongModel = buildFixture({ model: 'unapproved-model' })
    assert.throws(
      () =>
        validateClassifierRevision(
          wrongModel.evidence,
          wrongModel.registryById,
        ),
      /Saw: classifier provenance drift\./u,
    )

    const wrongProvider = buildFixture({ provider: 'other-provider' })
    assert.throws(
      () =>
        validateClassifierRevision(
          wrongProvider.evidence,
          wrongProvider.registryById,
        ),
      /Saw: classifier provenance drift\./u,
    )

    const wrongProfile = buildFixture({ requestProfileVersion: 'explicit-v1' })
    assert.throws(
      () =>
        validateClassifierRevision(
          wrongProfile.evidence,
          wrongProfile.registryById,
        ),
      /Saw: classifier provenance drift\./u,
    )

    const wrongCommit = buildFixture({ sourceCommitInProvenance: 'other-rev' })
    assert.throws(
      () =>
        validateClassifierRevision(
          wrongCommit.evidence,
          wrongCommit.registryById,
        ),
      /Saw: classifier provenance drift\./u,
    )
  })
})
