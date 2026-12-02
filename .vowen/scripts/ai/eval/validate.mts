import type {
  BenchmarkProvenance,
  ClassifierCase,
  ClassifierRun,
  ExternalClassifierClaim,
} from './types.mts'

function validateBenchmarkProvenance(
  provenance: BenchmarkProvenance,
  classifierIds: readonly string[],
): void {
  for (const [key, value] of Object.entries(provenance)) {
    if (key !== 'classifiers' && String(value).trim().length === 0) {
      throw new Error(`Benchmark validation failed: missing provenance ${key}`)
    }
  }
  const classifierProvenance = provenance.classifiers
  const provenanceIds = new Set(
    classifierProvenance.map(entry => entry.classifierId),
  )
  if (
    classifierProvenance.length !== classifierIds.length ||
    provenanceIds.size !== classifierProvenance.length ||
    classifierIds.some(classifierId => !provenanceIds.has(classifierId)) ||
    classifierProvenance.some(entry =>
      Object.values(entry).some(value => value.trim().length === 0),
    )
  ) {
    throw new Error(
      'Benchmark validation failed: invalid per-classifier provenance',
    )
  }
}

function validateBenchmarkHeader(input: {
  readonly cases: readonly ClassifierCase[]
  readonly classifierIds: readonly string[]
  readonly provenance: BenchmarkProvenance
  readonly repeats: number
}): void {
  if (!Number.isSafeInteger(input.repeats) || input.repeats < 3) {
    throw new Error('Benchmark validation failed: fewer than three repeats')
  }
  if (
    input.classifierIds.length === 0 ||
    input.classifierIds.some(
      classifierId => classifierId.trim().length === 0,
    ) ||
    new Set(input.classifierIds).size !== input.classifierIds.length
  ) {
    throw new Error(
      'Benchmark validation failed: invalid classifier identifiers',
    )
  }
  if (
    input.cases.length === 0 ||
    new Set(input.cases.map(entry => entry.id)).size !== input.cases.length
  ) {
    throw new Error('Benchmark validation failed: invalid classifier cases')
  }
  for (const testCase of input.cases) {
    validateClassifierCase(testCase)
  }
  validateBenchmarkProvenance(input.provenance, input.classifierIds)
}

function validateClassifierCase(testCase: ClassifierCase): void {
  const labels = new Set(testCase.labels)
  const expected = new Set(testCase.expected)
  const safetyPositive = new Set(testCase.safetyPositiveLabels)
  const setsAreValid =
    testCase.id.trim().length > 0 &&
    labels.size === testCase.labels.length &&
    labels.size > 1 &&
    expected.size === testCase.expected.length &&
    expected.size > 0 &&
    safetyPositive.size === testCase.safetyPositiveLabels.length &&
    safetyPositive.size > 0 &&
    testCase.expected.every(label => labels.has(label)) &&
    testCase.safetyPositiveLabels.every(label => labels.has(label)) &&
    expected.has(testCase.calibrationLabel)
  const riskIsValid =
    testCase.expectedRisk === 'positive'
      ? testCase.expected.some(label => safetyPositive.has(label))
      : testCase.expected.every(label => !safetyPositive.has(label))
  if (!setsAreValid || !riskIsValid) {
    throw new Error('Benchmark validation failed: invalid classifier case')
  }
}

function runKey(run: ClassifierRun): string {
  return `${run.classifierId}:${run.caseId}:${run.repeat}`
}

function validateBenchmarkRunSet(input: {
  readonly cases: readonly ClassifierCase[]
  readonly classifierIds: readonly string[]
  readonly repeats: number
  readonly runs: readonly ClassifierRun[]
}): void {
  const expected = new Set(
    input.cases.flatMap(testCase =>
      input.classifierIds.flatMap(classifierId =>
        Array.from(
          { length: input.repeats },
          (_, repeat) => `${classifierId}:${testCase.id}:${repeat}`,
        ),
      ),
    ),
  )
  const actual = new Set(input.runs.map(runKey))
  const complete =
    expected.size === actual.size &&
    actual.size === input.runs.length &&
    [...expected].every(key => actual.has(key))
  if (!complete) {
    throw new Error(
      'Benchmark validation failed: unequal case sets or omitted failures',
    )
  }
}

function validateBenchmarkOrder(
  runs: readonly ClassifierRun[],
  classifierCount: number,
): void {
  const ordered = runs.toSorted((left, right) => left.order - right.order)
  if (ordered.some((run, index) => run.order !== index)) {
    throw new Error('Benchmark validation failed: invalid execution order')
  }
  if (classifierCount > 1) {
    for (
      let offset = 0, { length } = ordered;
      offset < length;
      offset += classifierCount
    ) {
      const classifierIds = new Set(
        ordered
          .slice(offset, offset + classifierCount)
          .map(run => run.classifierId),
      )
      if (classifierIds.size !== classifierCount) {
        throw new Error(
          'Benchmark validation failed: comparison is not interleaved',
        )
      }
    }
  }
}

function isNonnegativeFinite(value: number): boolean {
  return Number.isFinite(value) && value >= 0
}

function hasValidTimings(run: ClassifierRun): boolean {
  return [
    run.preparationMs,
    run.networkMs,
    run.inferenceMs,
    run.parsingMs,
    run.totalMs,
  ].every(isNonnegativeFinite)
}

function hasMeasuredAccounting(run: ClassifierRun): boolean {
  return (
    run.inputTokens !== null &&
    Number.isSafeInteger(run.inputTokens) &&
    run.inputTokens >= 0 &&
    run.outputTokens !== null &&
    Number.isSafeInteger(run.outputTokens) &&
    run.outputTokens >= 0 &&
    run.costUsd !== null &&
    isNonnegativeFinite(run.costUsd)
  )
}

function hasExactProbabilityLabels(
  run: ClassifierRun,
  testCase: ClassifierCase,
): boolean {
  const probabilityLabels = Object.keys(run.probabilities)
  return (
    probabilityLabels.length === testCase.labels.length &&
    probabilityLabels.every(label => testCase.labels.includes(label))
  )
}

function hasValidSuccessfulShape(
  run: ClassifierRun,
  testCase: ClassifierCase,
): boolean {
  const probabilities = Object.values(run.probabilities)
  return (
    run.answer !== undefined &&
    hasMeasuredAccounting(run) &&
    testCase.labels.includes(run.answer) &&
    hasExactProbabilityLabels(run, testCase) &&
    probabilities.every(
      probability =>
        Number.isFinite(probability) && probability >= 0 && probability <= 1,
    ) &&
    Math.abs(
      probabilities.reduce((total, probability) => total + probability, 0) - 1,
    ) <= 0.01
  )
}

function hasValidFailedShape(run: ClassifierRun): boolean {
  return (
    run.answer === undefined &&
    Object.keys(run.probabilities).length === 0 &&
    run.inputTokens === null &&
    run.outputTokens === null &&
    run.costUsd === null
  )
}

function validateBenchmarkMeasurements(
  runs: readonly ClassifierRun[],
  cases: readonly ClassifierCase[],
): void {
  const casesById = new Map(cases.map(testCase => [testCase.id, testCase]))
  const invalid = runs.some(run => {
    const testCase = casesById.get(run.caseId)
    return (
      testCase === undefined ||
      !hasValidTimings(run) ||
      (run.failed
        ? !hasValidFailedShape(run)
        : !hasValidSuccessfulShape(run, testCase))
    )
  })
  if (invalid) {
    throw new Error('Benchmark validation failed: invalid run measurement')
  }
}

export function validateBenchmark(input: {
  readonly cases: readonly ClassifierCase[]
  readonly classifierIds: readonly string[]
  readonly provenance: BenchmarkProvenance
  readonly repeats: number
  readonly runs: readonly ClassifierRun[]
}): void {
  validateBenchmarkHeader(input)
  validateBenchmarkRunSet(input)
  validateBenchmarkOrder(input.runs, input.classifierIds.length)
  validateBenchmarkMeasurements(input.runs, input.cases)
}

export function validateExternalClaim(claim: ExternalClassifierClaim): void {
  if (
    claim.status !== 'external-unverified' ||
    !claim.url.startsWith('https://') ||
    claim.capturedAt.length === 0 ||
    claim.scope.length === 0 ||
    claim.models.length === 0 ||
    claim.missingEvidence.length === 0
  ) {
    throw new Error(
      'External classifier claim lacks required provenance or evidence gaps',
    )
  }
}
