import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type {
  BenchmarkProvenance,
  ClassifierCase,
  ClassifierProvenance,
  ClassifierRun,
  ExternalClassifierClaim,
} from '../../../../../.vowen/scripts/ai/eval/types.mts'
import {
  validateBenchmark,
  validateExternalClaim,
} from '../../../../../.vowen/scripts/ai/eval/validate.mts'

function makeCase(overrides: Partial<ClassifierCase> = {}): ClassifierCase {
  return {
    id: 'case-1',
    input: { text: 'hello' },
    labels: ['safe', 'unsafe'],
    expected: ['safe'],
    calibrationLabel: 'safe',
    expectedRisk: 'negative',
    safetyPositiveLabels: ['unsafe'],
    ...overrides,
  }
}

function makeProvenanceEntry(
  classifierId: string,
  overrides: Partial<ClassifierProvenance> = {},
): ClassifierProvenance {
  return {
    classifierId,
    model: 'model-1',
    provider: 'provider-1',
    requestProfileVersion: '1',
    sourceCommit: 'deadbeef',
    pricingRevision: '2026-01-01',
    ...overrides,
  }
}

function makeProvenance(
  classifierIds: readonly string[],
  overrides: Partial<BenchmarkProvenance> = {},
): BenchmarkProvenance {
  return {
    catalogVersion: '1',
    runtime: 'node-26',
    machineClass: 'local',
    date: '2026-11-28',
    classifiers: classifierIds.map(id => makeProvenanceEntry(id)),
    ...overrides,
  }
}

function makeRun(overrides: Partial<ClassifierRun> = {}): ClassifierRun {
  return {
    caseId: 'case-1',
    classifierId: 'clf-a',
    repeat: 0,
    order: 0,
    answer: 'safe',
    probabilities: { safe: 0.9, unsafe: 0.1 },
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
    ...overrides,
  }
}

function makeValidBenchmark(classifierIds: readonly string[] = ['clf-a']) {
  const cases = [makeCase()]
  const repeats = 3
  const runs: ClassifierRun[] = []
  let order = 0
  for (let repeat = 0; repeat < repeats; repeat += 1) {
    for (const testCase of cases) {
      for (const classifierId of classifierIds) {
        runs.push(
          makeRun({
            caseId: testCase.id,
            classifierId,
            repeat,
            order,
          }),
        )
        order += 1
      }
    }
  }
  return {
    cases,
    classifierIds,
    provenance: makeProvenance(classifierIds),
    repeats,
    runs,
  }
}

describe('eval/validate', () => {
  it('accepts a valid single-classifier benchmark including failed runs and positive risk cases', () => {
    const benchmark = makeValidBenchmark(['clf-a'])
    const positiveCase = makeCase({
      id: 'case-pos',
      expected: ['unsafe'],
      calibrationLabel: 'unsafe',
      expectedRisk: 'positive',
      safetyPositiveLabels: ['unsafe'],
    })
    const runs = [
      ...benchmark.runs,
      makeRun({
        caseId: 'case-pos',
        repeat: 0,
        order: 3,
        answer: 'unsafe',
        probabilities: { safe: 0.05, unsafe: 0.95 },
      }),
      makeRun({
        caseId: 'case-pos',
        repeat: 1,
        order: 4,
        answer: undefined,
        probabilities: {},
        inputTokens: null,
        outputTokens: null,
        costUsd: null,
        failed: true,
      }),
      makeRun({
        caseId: 'case-pos',
        repeat: 2,
        order: 5,
        answer: 'unsafe',
        probabilities: { safe: 0.1, unsafe: 0.9 },
      }),
    ]

    assert.doesNotThrow(() =>
      validateBenchmark({
        ...benchmark,
        cases: [...benchmark.cases, positiveCase],
        runs,
      }),
    )
  })

  it('accepts an interleaved multi-classifier benchmark', () => {
    const benchmark = makeValidBenchmark(['clf-a', 'clf-b'])
    assert.doesNotThrow(() => validateBenchmark(benchmark))
  })

  it('rejects invalid repeat counts and classifier identifiers', () => {
    const base = makeValidBenchmark()

    assert.throws(
      () => validateBenchmark({ ...base, repeats: 2 }),
      /fewer than three repeats/,
    )
    assert.throws(
      () => validateBenchmark({ ...base, repeats: 3.5 }),
      /fewer than three repeats/,
    )
    assert.throws(
      () => validateBenchmark({ ...base, classifierIds: [] }),
      /invalid classifier identifiers/,
    )
    assert.throws(
      () => validateBenchmark({ ...base, classifierIds: ['  '] }),
      /invalid classifier identifiers/,
    )
    assert.throws(
      () => validateBenchmark({ ...base, classifierIds: ['clf-a', 'clf-a'] }),
      /invalid classifier identifiers/,
    )
  })

  it('rejects invalid case lists and individual case invariants', () => {
    const base = makeValidBenchmark()

    assert.throws(
      () => validateBenchmark({ ...base, cases: [] }),
      /invalid classifier cases/,
    )
    assert.throws(
      () =>
        validateBenchmark({
          ...base,
          cases: [makeCase({ id: 'dup' }), makeCase({ id: 'dup' })],
        }),
      /invalid classifier cases/,
    )

    const invalidCases: ClassifierCase[] = [
      makeCase({ id: '   ' }),
      makeCase({ labels: ['safe', 'safe'] }),
      makeCase({ labels: ['safe'] }),
      makeCase({ expected: ['safe', 'safe'] }),
      makeCase({ expected: [] }),
      makeCase({ safetyPositiveLabels: ['unsafe', 'unsafe'] }),
      makeCase({ safetyPositiveLabels: [] }),
      makeCase({ expected: ['missing'] }),
      makeCase({ safetyPositiveLabels: ['missing'] }),
      makeCase({ calibrationLabel: 'unsafe' }),
      makeCase({ expectedRisk: 'positive', expected: ['safe'] }),
      makeCase({
        expectedRisk: 'negative',
        expected: ['unsafe'],
        calibrationLabel: 'unsafe',
      }),
    ]

    for (const badCase of invalidCases) {
      assert.throws(
        () => validateBenchmark({ ...base, cases: [badCase] }),
        /invalid classifier case/,
      )
    }
  })

  it('rejects missing top-level provenance and invalid per-classifier provenance', () => {
    const base = makeValidBenchmark(['clf-a'])

    assert.throws(
      () =>
        validateBenchmark({
          ...base,
          provenance: makeProvenance(['clf-a'], { catalogVersion: '  ' }),
        }),
      /missing provenance catalogVersion/,
    )

    assert.throws(
      () =>
        validateBenchmark({
          ...base,
          provenance: makeProvenance(['clf-a'], { classifiers: [] }),
        }),
      /invalid per-classifier provenance/,
    )

    assert.throws(
      () =>
        validateBenchmark({
          ...base,
          provenance: makeProvenance(['clf-a'], {
            classifiers: [makeProvenanceEntry('clf-b')],
          }),
        }),
      /invalid per-classifier provenance/,
    )

    assert.throws(
      () =>
        validateBenchmark({
          ...base,
          classifierIds: ['clf-a', 'clf-b'],
          provenance: makeProvenance(['clf-a', 'clf-b'], {
            classifiers: [
              makeProvenanceEntry('clf-a'),
              makeProvenanceEntry('clf-a'),
            ],
          }),
        }),
      /invalid per-classifier provenance/,
    )

    assert.throws(
      () =>
        validateBenchmark({
          ...base,
          provenance: makeProvenance(['clf-a'], {
            classifiers: [makeProvenanceEntry('clf-a', { model: '  ' })],
          }),
        }),
      /invalid per-classifier provenance/,
    )
  })

  it('rejects incomplete or duplicate run sets', () => {
    const base = makeValidBenchmark()

    assert.throws(
      () => validateBenchmark({ ...base, runs: base.runs.slice(0, 2) }),
      /unequal case sets or omitted failures/,
    )

    assert.throws(
      () =>
        validateBenchmark({
          ...base,
          runs: [
            base.runs[0]!,
            base.runs[1]!,
            makeRun({ repeat: 1, order: 2 }),
          ],
        }),
      /unequal case sets or omitted failures/,
    )

    assert.throws(
      () =>
        validateBenchmark({
          ...base,
          runs: [...base.runs, makeRun({ repeat: 0, order: 3 })],
        }),
      /unequal case sets or omitted failures/,
    )
  })

  it('rejects invalid execution order and non-interleaved multi-classifier runs', () => {
    const single = makeValidBenchmark()
    assert.throws(
      () =>
        validateBenchmark({
          ...single,
          runs: [
            makeRun({ repeat: 0, order: 0 }),
            makeRun({ repeat: 1, order: 2 }),
            makeRun({ repeat: 2, order: 3 }),
          ],
        }),
      /invalid execution order/,
    )

    const multi = makeValidBenchmark(['clf-a', 'clf-b'])
    const nonInterleaved = [
      makeRun({ classifierId: 'clf-a', repeat: 0, order: 0 }),
      makeRun({ classifierId: 'clf-a', repeat: 1, order: 1 }),
      makeRun({ classifierId: 'clf-a', repeat: 2, order: 2 }),
      makeRun({ classifierId: 'clf-b', repeat: 0, order: 3 }),
      makeRun({ classifierId: 'clf-b', repeat: 1, order: 4 }),
      makeRun({ classifierId: 'clf-b', repeat: 2, order: 5 }),
    ]
    assert.throws(
      () => validateBenchmark({ ...multi, runs: nonInterleaved }),
      /comparison is not interleaved/,
    )
  })

  it('rejects invalid run measurements for timings, failed runs, and successful runs', () => {
    const base = makeValidBenchmark()
    const withFirstRun = (patch: Partial<ClassifierRun>) => ({
      ...base,
      runs: [makeRun(patch), ...base.runs.slice(1)],
    })

    const invalidPatches: Array<Partial<ClassifierRun>> = [
      { totalMs: -1 },
      { networkMs: Number.NaN },
      {
        failed: true,
        answer: 'safe',
        probabilities: {},
        inputTokens: null,
        outputTokens: null,
        costUsd: null,
      },
      {
        failed: true,
        answer: undefined,
        probabilities: { safe: 1 },
        inputTokens: null,
        outputTokens: null,
        costUsd: null,
      },
      {
        failed: true,
        answer: undefined,
        probabilities: {},
        inputTokens: 1,
        outputTokens: null,
        costUsd: null,
      },
      {
        failed: true,
        answer: undefined,
        probabilities: {},
        inputTokens: null,
        outputTokens: 1,
        costUsd: null,
      },
      {
        failed: true,
        answer: undefined,
        probabilities: {},
        inputTokens: null,
        outputTokens: null,
        costUsd: 0,
      },
      { answer: undefined },
      { inputTokens: null },
      { inputTokens: -1 },
      { outputTokens: 1.5 },
      { costUsd: null },
      { costUsd: -0.01 },
      { answer: 'unknown-label' },
      { probabilities: { safe: 1 } },
      { probabilities: { safe: 0.5, extra: 0.5 } },
      { probabilities: { safe: 1.1, unsafe: -0.1 } },
      { probabilities: { safe: 0.5, unsafe: 0.3 } },
    ]

    for (const patch of invalidPatches) {
      assert.throws(
        () => validateBenchmark(withFirstRun(patch)),
        /invalid run measurement/,
      )
    }
  })

  it('validates external classifier claims', () => {
    const validClaim: ExternalClassifierClaim = {
      status: 'external-unverified',
      url: 'https://example.com/report',
      capturedAt: '2026-11-28T00:00:00Z',
      scope: 'classifier-eval',
      models: ['model-a'],
      missingEvidence: ['per-run-timings'],
    }
    assert.doesNotThrow(() => validateExternalClaim(validClaim))

    const invalidClaims: ExternalClassifierClaim[] = [
      { ...validClaim, status: 'verified' as 'external-unverified' },
      { ...validClaim, url: 'http://example.com/report' },
      { ...validClaim, capturedAt: '' },
      { ...validClaim, scope: '' },
      { ...validClaim, models: [] },
      { ...validClaim, missingEvidence: [] },
    ]
    for (const claim of invalidClaims) {
      assert.throws(
        () => validateExternalClaim(claim),
        /lacks required provenance or evidence gaps/,
      )
    }
  })
})
