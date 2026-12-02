import crypto from 'node:crypto'

import { Value } from '@sinclair/typebox/value'

import {
  aggregateClassifierRuns,
  NORMALIZED_MULTICLASS_BRIER_DEFINITION,
} from './aggregate.mts'
import { BenchmarkDocumentSchema, BenchmarkReceiptSchema } from './schema.mts'
import { validateBenchmark } from './validate.mts'
import { classifierBenchmarkVerdict } from './verdict.mts'
import type { BenchmarkDocument, BenchmarkReceipt } from './types.mts'

export function canonicalBenchmarkValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalBenchmarkValue)
  }
  if (typeof value !== 'object' || value === null) {
    return value
  }
  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => [key, canonicalBenchmarkValue(child)]),
  )
}

function benchmarkDigest(value: unknown): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(canonicalBenchmarkValue(value)))
    .digest('hex')
}

export function createBenchmarkReceipt(
  document: BenchmarkDocument,
): BenchmarkReceipt {
  if (!Value.Check(BenchmarkDocumentSchema, document)) {
    throw new Error(
      'Benchmark receipt input rejected. Where: exported receipt boundary. Saw: a value outside the benchmark document schema. Wanted: one complete BenchmarkDocument. Fix: correct the cases, provenance, repeats, and runs before creating a receipt.',
    )
  }
  validateBenchmark(document)
  const cacheModes = ['all', 'cached', 'uncached'] as const
  const aggregates = document.classifierIds.flatMap(classifierId =>
    cacheModes.map(cacheMode => {
      const aggregate = aggregateClassifierRuns(
        classifierId,
        document.cases,
        document.runs,
        { cacheMode: cacheMode },
      )
      return {
        __proto__: null,
        aggregate,
        verdict: classifierBenchmarkVerdict(aggregate),
      }
    }),
  )
  const receipt = {
    __proto__: null,
    schemaVersion: '2' as const,
    provenance: document.provenance,
    classifierIds: [...document.classifierIds],
    repeats: document.repeats,
    caseDigest: benchmarkDigest(document.cases),
    runDigest: benchmarkDigest(document.runs),
    brierDefinition: NORMALIZED_MULTICLASS_BRIER_DEFINITION,
    aggregates,
  }
  const completeReceipt = {
    ...receipt,
    receiptDigest: benchmarkDigest(receipt),
  }
  if (!Value.Check(BenchmarkReceiptSchema, completeReceipt)) {
    throw new Error(
      'Benchmark receipt output rejected. Where: exported receipt boundary. Saw: an aggregate outside the receipt schema. Wanted: one complete BenchmarkReceipt. Fix: correct the benchmark aggregation before exporting the receipt.',
    )
  }
  return completeReceipt
}
