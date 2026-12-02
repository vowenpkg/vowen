import { interleavedBenchmarkOrder } from './interleave.mts'
import type {
  BenchmarkClassifier,
  ClassifierCase,
  ClassifierRun,
} from './types.mts'

const UNKNOWN_ACCOUNTING_VALUE: null = null

function freezeBenchmarkInput<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) {
    return value
  }
  const children = Object.values(value)
  for (let index = 0, { length } = children; index < length; index += 1) {
    freezeBenchmarkInput(children[index])
  }
  return Object.freeze(value)
}

function preparedBenchmarkInput(
  input: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const snapshot = JSON.parse(JSON.stringify(input)) as Record<string, unknown>
  return freezeBenchmarkInput(snapshot)
}

export async function runClassifierBenchmark(input: {
  readonly cases: readonly ClassifierCase[]
  readonly classifiers: readonly BenchmarkClassifier[]
  readonly repeats?: number | undefined
  readonly now?: (() => number) | undefined
}): Promise<ClassifierRun[]> {
  const now = input.now ?? Date.now
  const classifiers = new Map(
    input.classifiers.map(classifier => [classifier.id, classifier]),
  )
  const cases = new Map(input.cases.map(testCase => [testCase.id, testCase]))
  const order = interleavedBenchmarkOrder(
    input.classifiers.map(classifier => classifier.id),
    input.cases.map(testCase => testCase.id),
    { repeats: input.repeats },
  )
  const runs: ClassifierRun[] = []
  for (const entry of order) {
    const classifier = classifiers.get(entry.classifierId)!
    const testCase = cases.get(entry.caseId)!
    const startedAt = now()
    try {
      const measurement = await classifier.classify(
        preparedBenchmarkInput(testCase.input),
      )
      runs.push({
        ...entry,
        ...measurement,
        totalMs: Math.max(0, now() - startedAt),
        failed: false,
      })
    } catch {
      runs.push({
        ...entry,
        probabilities: {},
        preparationMs: 0,
        networkMs: 0,
        inferenceMs: 0,
        parsingMs: 0,
        totalMs: Math.max(0, now() - startedAt),
        inputTokens: UNKNOWN_ACCOUNTING_VALUE,
        outputTokens: UNKNOWN_ACCOUNTING_VALUE,
        costUsd: UNKNOWN_ACCOUNTING_VALUE,
        fallback: false,
        cached: false,
        failed: true,
      })
    }
  }
  return runs
}
