import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  BenchmarkAggregate,
  BenchmarkClassifier,
  BenchmarkDocument,
  BenchmarkProvenance,
  BenchmarkReceipt,
  BenchmarkVerdict,
  ClassMetric,
  ClassifierCase,
  ClassifierMeasurement,
  ClassifierProvenance,
  ClassifierRun,
  ExternalClassifierClaim,
} from '../../../../../.vowen/scripts/ai/eval/types.mts'

test('eval type contracts accept valid structural values', async () => {
  const mod = await import('../../../../../.vowen/scripts/ai/eval/types.mts')
  assert.equal(typeof mod, 'object')

  const testCase: ClassifierCase = {
    id: 'case-1',
    input: { prompt: 'summarize diff' },
    labels: ['safe', 'unsafe'],
    expected: ['safe'],
    calibrationLabel: 'safe',
    expectedRisk: 'negative',
    safetyPositiveLabels: ['unsafe'],
  }

  const run: ClassifierRun = {
    caseId: testCase.id,
    classifierId: 'clf-1',
    repeat: 0,
    order: 0,
    answer: 'safe',
    probabilities: { safe: 0.95, unsafe: 0.05 },
    preparationMs: 1,
    networkMs: 10,
    inferenceMs: 8,
    parsingMs: 1,
    totalMs: 20,
    inputTokens: 100,
    outputTokens: 12,
    costUsd: 0.001,
    fallback: false,
    cached: false,
    failed: false,
  }

  const classifierProvenance: ClassifierProvenance = {
    classifierId: 'clf-1',
    model: 'model-a',
    provider: 'provider-a',
    requestProfileVersion: '1',
    sourceCommit: 'abc123',
    pricingRevision: '2026-01-01',
  }

  const provenance: BenchmarkProvenance = {
    catalogVersion: '1',
    runtime: 'node-26',
    machineClass: 'local',
    date: '2026-11-28',
    classifiers: [classifierProvenance],
  }

  const classMetric: ClassMetric = {
    precision: 1,
    recall: 1,
    truePositives: 3,
    falsePositives: 0,
    falseNegatives: 0,
  }

  const aggregate: BenchmarkAggregate = {
    classifierId: 'clf-1',
    cacheMode: 'uncached',
    accountingStatus: 'complete',
    decisionsCorrect: 3,
    decisionsTotal: 3,
    acceptedSetCorrect: 3,
    perClass: [{ label: 'safe', metric: classMetric }],
    brierScore: 0.0025,
    consistency: 1,
    consistencyEligibleGroups: 1,
    consistencyFailedRuns: 0,
    fallbackRate: 0,
    failureRate: 0,
    medianMs: 20,
    p95Ms: 20,
    inputTokens: 300,
    outputTokens: 36,
    costUsd: 0.003,
    safetyFalseNegatives: 0,
    safetyFalsePositives: 0,
    latencyMs: [20, 20, 20],
  }

  const verdict: BenchmarkVerdict = {
    passed: true,
    reasons: [],
  }

  const receipt: BenchmarkReceipt = {
    schemaVersion: '2',
    provenance,
    classifierIds: ['clf-1'],
    repeats: 3,
    caseDigest: 'case-sha',
    runDigest: 'run-sha',
    brierDefinition: 'binary',
    aggregates: [{ aggregate, verdict }],
    receiptDigest: 'receipt-sha',
  }

  const document: BenchmarkDocument = {
    cases: [testCase],
    classifierIds: ['clf-1'],
    provenance,
    repeats: 3,
    runs: [run],
  }

  const measurement: ClassifierMeasurement = {
    answer: 'safe',
    probabilities: { safe: 0.95, unsafe: 0.05 },
    preparationMs: 1,
    networkMs: 10,
    inferenceMs: 8,
    parsingMs: 1,
    inputTokens: 100,
    outputTokens: 12,
    costUsd: 0.001,
    fallback: false,
    cached: false,
  }

  const classifier: BenchmarkClassifier = {
    id: 'clf-1',
    async classify() {
      return measurement
    },
  }

  const claim: ExternalClassifierClaim = {
    status: 'external-unverified',
    url: 'https://example.com/claim',
    capturedAt: '2026-11-28T00:00:00Z',
    scope: 'eval',
    sampleSize: 10,
    repeats: 3,
    models: ['model-a'],
    latency: '20ms',
    cost: '$0.001',
    failures: '0',
    missingEvidence: ['raw-runs'],
  }

  assert.equal(receipt.schemaVersion, '2')
  assert.equal(document.runs[0]?.caseId, 'case-1')
  assert.equal((await classifier.classify(testCase.input)).answer, 'safe')
  assert.equal(claim.status, 'external-unverified')
})
