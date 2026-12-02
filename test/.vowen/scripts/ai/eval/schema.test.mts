import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Value } from '@sinclair/typebox/value'

import {
  BenchmarkAggregateSchema,
  BenchmarkDocumentSchema,
  BenchmarkProvenanceSchema,
  BenchmarkReceiptSchema,
  BenchmarkVerdictSchema,
  ClassifierCaseSchema,
  ClassifierProvenanceSchema,
  ClassifierRunSchema,
  ExternalClassifierClaimSchema,
} from '../../../../../.vowen/scripts/ai/eval/schema.mts'

describe('schema', () => {
  it('validates and rejects ClassifierCaseSchema and ClassifierRunSchema', () => {
    const validCase = {
      id: 'case-1',
      input: { text: 'hello' },
      labels: ['safe', 'risky'],
      expected: ['safe'],
      calibrationLabel: 'safe',
      expectedRisk: 'negative',
      safetyPositiveLabels: ['risky'],
    }
    assert.equal(Value.Check(ClassifierCaseSchema, validCase), true)
    assert.equal(
      Value.Check(ClassifierCaseSchema, { ...validCase, labels: ['only-one'] }),
      false,
    )
    assert.equal(
      Value.Check(ClassifierCaseSchema, { ...validCase, extra: true }),
      false,
    )

    const validRun = {
      caseId: 'case-1',
      classifierId: 'clf-a',
      repeat: 0,
      order: 0,
      answer: 'safe',
      probabilities: { safe: 0.9, risky: 0.1 },
      preparationMs: 1,
      networkMs: 2,
      inferenceMs: 3,
      parsingMs: 1,
      totalMs: 7,
      inputTokens: null,
      outputTokens: 5,
      costUsd: null,
      fallback: false,
      cached: false,
      failed: false,
    }
    assert.equal(Value.Check(ClassifierRunSchema, validRun), true)
    assert.equal(
      Value.Check(ClassifierRunSchema, {
        ...validRun,
        probabilities: { safe: 1.5 },
      }),
      false,
    )
  })

  it('validates provenance, document, aggregate, verdict, receipt, and claim schemas', () => {
    const classifierProvenance = {
      classifierId: 'clf-a',
      model: 'm1',
      provider: 'p1',
      requestProfileVersion: 'v1',
      sourceCommit: 'abc',
      pricingRevision: 'r1',
    }
    assert.equal(
      Value.Check(ClassifierProvenanceSchema, classifierProvenance),
      true,
    )

    const provenance = {
      catalogVersion: '1',
      runtime: 'node-26',
      machineClass: 'local',
      date: '2026-09-17',
      classifiers: [classifierProvenance],
    }
    assert.equal(Value.Check(BenchmarkProvenanceSchema, provenance), true)

    const validCase = {
      id: 'case-1',
      input: {},
      labels: ['a', 'b'],
      expected: ['a'],
      calibrationLabel: 'a',
      expectedRisk: 'negative',
      safetyPositiveLabels: ['b'],
    }
    const validRun = {
      caseId: 'case-1',
      classifierId: 'clf-a',
      repeat: 0,
      order: 0,
      probabilities: { a: 1, b: 0 },
      preparationMs: 0,
      networkMs: 0,
      inferenceMs: 0,
      parsingMs: 0,
      totalMs: 0,
      inputTokens: 1,
      outputTokens: 1,
      costUsd: 0,
      fallback: false,
      cached: false,
      failed: false,
    }
    const document = {
      cases: [validCase],
      classifierIds: ['clf-a'],
      provenance,
      repeats: 3,
      runs: [validRun],
    }
    assert.equal(Value.Check(BenchmarkDocumentSchema, document), true)
    assert.equal(
      Value.Check(BenchmarkDocumentSchema, { ...document, repeats: 2 }),
      false,
    )

    const aggregate = {
      classifierId: 'clf-a',
      cacheMode: 'all',
      accountingStatus: 'complete',
      decisionsCorrect: 1,
      decisionsTotal: 1,
      acceptedSetCorrect: 1,
      perClass: [
        {
          label: 'a',
          metric: {
            precision: 1,
            recall: 1,
            truePositives: 1,
            falsePositives: 0,
            falseNegatives: 0,
          },
        },
      ],
      brierScore: 0,
      consistency: 1,
      consistencyEligibleGroups: 1,
      consistencyFailedRuns: 0,
      fallbackRate: 0,
      failureRate: 0,
      medianMs: 0,
      p95Ms: 0,
      inputTokens: 1,
      outputTokens: 1,
      costUsd: 0,
      safetyFalseNegatives: 0,
      safetyFalsePositives: 0,
      latencyMs: [0],
    }
    assert.equal(Value.Check(BenchmarkAggregateSchema, aggregate), true)

    const verdict = { passed: true, reasons: [] }
    assert.equal(Value.Check(BenchmarkVerdictSchema, verdict), true)

    const digest = 'a'.repeat(64)
    const receipt = {
      schemaVersion: '2',
      provenance,
      classifierIds: ['clf-a'],
      repeats: 3,
      caseDigest: digest,
      runDigest: digest,
      brierDefinition: 'def',
      aggregates: [{ aggregate, verdict }],
      receiptDigest: digest,
    }
    assert.equal(Value.Check(BenchmarkReceiptSchema, receipt), true)
    assert.equal(
      Value.Check(BenchmarkReceiptSchema, { ...receipt, receiptDigest: 'bad' }),
      false,
    )

    const claim = {
      status: 'external-unverified',
      url: 'https://example.com/claim',
      capturedAt: '2026-09-17',
      scope: 'demo',
      models: ['m1'],
      missingEvidence: ['raw runs'],
    }
    assert.equal(Value.Check(ExternalClassifierClaimSchema, claim), true)
    assert.equal(
      Value.Check(ExternalClassifierClaimSchema, {
        ...claim,
        url: 'http://insecure.example.com',
      }),
      false,
    )
  })
})
