import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { classifierRevisionEvidenceValue } from '../../../../../.vowen/scripts/ai/classifiers/schema.mts'
import type {
  ClassifierQuestionDefinition,
  ClassifierRevisionEvidence,
} from '../../../../../.vowen/scripts/ai/classifiers/types.mts'
import { createBenchmarkReceipt } from '../../../../../.vowen/scripts/ai/eval/receipt.mts'
import type {
  BenchmarkDocument,
  ClassifierCase,
  ClassifierRun,
} from '../../../../../.vowen/scripts/ai/eval/types.mts'

const DIGEST_PATTERN = /^[0-9a-f]{64}$/u

function makeCase(id: string): ClassifierCase {
  return {
    id,
    input: { text: `case-${id}` },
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
): ClassifierRun {
  return {
    caseId,
    classifierId,
    repeat,
    order,
    answer: 'keep',
    probabilities: { keep: 0.9, drop: 0.1 },
    preparationMs: 1,
    networkMs: 2,
    inferenceMs: 3,
    parsingMs: 1,
    totalMs: 7,
    inputTokens: 10,
    outputTokens: 5,
    costUsd: 0.001,
    fallback: false,
    cached: false,
    failed: false,
  }
}

function makeValidEvidence(
  questions: readonly ClassifierQuestionDefinition[],
  changedQuestion: ClassifierQuestionDefinition,
): ClassifierRevisionEvidence {
  const cases = [makeCase('c-dev'), makeCase('c-hold')]
  const baselineId = 'compaction-base'
  const candidateId = 'compaction-cand'
  const runs: ClassifierRun[] = []
  let order = 0
  for (let repeat = 0; repeat < 3; repeat += 1) {
    for (const testCase of cases) {
      runs.push(makeRun(baselineId, testCase.id, repeat, order))
      order += 1
      runs.push(makeRun(candidateId, testCase.id, repeat, order))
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
          requestProfileVersion: 'compaction-v1',
          sourceCommit: 'commit-1',
          pricingRevision: 'p1',
        },
        {
          classifierId: candidateId,
          model: 'jev-1.13.0',
          provider: 'typesafe',
          requestProfileVersion: 'compaction-v1',
          sourceCommit: 'commit-2',
          pricingRevision: 'p1',
        },
      ],
    },
    repeats: 3,
    runs,
  }
  const receipt = createBenchmarkReceipt(recordedBenchmark)
  return {
    baseline: {
      answerSpaceVersion: '1',
      benchmarkClassifierId: baselineId,
      classifierId: 'compaction',
      evaluationSemantics: 'rubric-v1',
      questionRevision: 'compaction-v1',
      questions,
      sourceRevision: 'commit-1',
    },
    candidate: {
      answerSpaceVersion: '2',
      benchmarkClassifierId: candidateId,
      classifierId: 'compaction',
      evaluationSemantics: 'rubric-v1',
      questionRevision: 'compaction-v2',
      questions: [changedQuestion, ...questions.slice(1)],
      sourceRevision: 'commit-2',
    },
    caseFamilies: [
      { caseId: 'c-dev', familyId: 'fam-dev', partition: 'development' },
      { caseId: 'c-hold', familyId: 'fam-hold', partition: 'holdout' },
    ],
    changedQuestionIds: [questions[0]!.id],
    classifierId: 'compaction',
    corpusDigest: receipt.caseDigest,
    failingCaseIds: ['c-dev'],
    receipt,
    recordedBenchmark,
    receiptDigest: receipt.receiptDigest,
    schemaVersion: '1',
  }
}

describe('classifiers/schema', () => {
  it('accepts valid revision evidence covering all answer-space variants', () => {
    const questions: ClassifierQuestionDefinition[] = [
      {
        id: 'q_choice',
        instructions: 'Pick a choice',
        statePaths: ['a'],
        answerSpace: {
          kind: 'choice',
          criteria: { alpha: 'first', beta: 'second' },
        },
      },
      {
        id: 'q_noul_plain',
        instructions: 'Decide true or false',
        statePaths: [],
        answerSpace: { kind: 'noul' },
      },
      {
        id: 'q_noul_criteria',
        instructions: 'Decide with criteria',
        statePaths: ['b'],
        answerSpace: {
          kind: 'noul',
          criteria: { false: 'no', true: 'yes' },
        },
      },
      {
        id: 'q_score',
        instructions: 'Score quality',
        statePaths: ['c'],
        answerSpace: {
          kind: 'score',
          levels: [
            { label: 'low', score: 0, situation: 'poor' },
            { label: 'high', score: 1, situation: 'good' },
          ],
        },
      },
      {
        id: 'q_gen_choice',
        instructions: 'Generated choice',
        statePaths: ['d'],
        answerSpace: {
          kind: 'generated',
          primitive: 'choice',
          contractVersion: 'v1',
          criteria: { one: 'first', two: 'second' },
        },
      },
      {
        id: 'q_gen_noul',
        instructions: 'Generated noul',
        statePaths: ['e'],
        answerSpace: {
          kind: 'generated',
          primitive: 'noul',
          contractVersion: 'v1',
          criteria: { false: 'nope', true: 'yep' },
        },
      },
      {
        id: 'q_gen_noul_plain',
        instructions: 'Generated noul without criteria',
        statePaths: ['f'],
        answerSpace: {
          kind: 'generated',
          primitive: 'noul',
          contractVersion: 'v1',
        },
      },
      {
        id: 'q_gen_score',
        instructions: 'Generated score',
        statePaths: ['g'],
        answerSpace: {
          kind: 'generated',
          primitive: 'score',
          contractVersion: 'v1',
          levels: [
            { label: 'bad', score: 0, situation: 'bad' },
            { label: 'ok', score: 1, situation: 'ok' },
          ],
        },
      },
    ]
    const updated: ClassifierQuestionDefinition = {
      ...questions[0]!,
      instructions: 'Pick a refined choice',
    }
    const evidence = makeValidEvidence(questions, updated)
    const parsed = classifierRevisionEvidenceValue(evidence)
    assert.equal(parsed, evidence)
    assert.match(parsed.receiptDigest, DIGEST_PATTERN)
  })

  it('rejects malformed evidence objects across schema constraints', () => {
    const baseQuestion: ClassifierQuestionDefinition = {
      id: 'q_choice',
      instructions: 'Pick one',
      statePaths: [],
      answerSpace: {
        kind: 'choice',
        criteria: { a: 'first', b: 'second' },
      },
    }
    const valid = makeValidEvidence([baseQuestion], {
      ...baseQuestion,
      instructions: 'Pick two',
    })

    const malformedCases: unknown[] = [
      null,
      'not-an-object',
      {},
      { ...valid, extraField: true },
      { ...valid, schemaVersion: '2' },
      { ...valid, classifierId: 'unknown-classifier' },
      { ...valid, corpusDigest: 'not-a-sha256' },
      { ...valid, receiptDigest: '1234' },
      { ...valid, changedQuestionIds: [] },
      { ...valid, changedQuestionIds: ['q1', 'q2', 'q3'] },
      { ...valid, failingCaseIds: [] },
      { ...valid, caseFamilies: [valid.caseFamilies[0]] },
      {
        ...valid,
        caseFamilies: [
          { caseId: 'c-dev', familyId: 'fam', partition: 'other' },
          valid.caseFamilies[1],
        ],
      },
      {
        ...valid,
        baseline: { ...valid.baseline, answerSpaceVersion: '0' },
      },
      {
        ...valid,
        candidate: { ...valid.candidate, questions: [] },
      },
      {
        ...valid,
        baseline: {
          ...valid.baseline,
          questions: [
            {
              id: 'q_bad_score',
              instructions: 'Only one level',
              statePaths: [],
              answerSpace: {
                kind: 'score',
                levels: [{ label: 'only', score: 1, situation: 'single' }],
              },
            },
          ],
        },
      },
    ]

    for (const candidate of malformedCases) {
      assert.throws(
        () => classifierRevisionEvidenceValue(candidate),
        /Classifier revision rejected\. Where: promotion evidence\. Saw: a malformed evidence object\./u,
      )
    }
  })
})
