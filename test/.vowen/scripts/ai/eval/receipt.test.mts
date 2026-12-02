import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { BenchmarkDocument } from '../../../../../.vowen/scripts/ai/eval/types.mts'

interface ReceiptMockState {
  rejectReceiptOutput?: boolean | undefined
}

const MOCK_KEY = Symbol.for('vowen.ai.eval.receipt.test.mocks')
const mockState: ReceiptMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const EVAL_DIR = path.resolve(process.cwd(), '.vowen/scripts/ai/eval')
const TARGET_URL = pathToFileURL(path.join(EVAL_DIR, 'receipt.mts')).href
const SCHEMA_URL = pathToFileURL(path.join(EVAL_DIR, 'schema.mts')).href
const MOCK_QUERY = '?receipt-mock=1'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === TARGET_URL &&
      specifier === '@sinclair/typebox/value'
    ) {
      const resolved = nextResolve(specifier, context)
      return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.endsWith(MOCK_QUERY)) {
      const realUrl = url.slice(0, -MOCK_QUERY.length)
      return {
        format: 'module',
        shortCircuit: true,
        source: `
import { Value as RealValue } from ${JSON.stringify(realUrl)}
import { BenchmarkReceiptSchema } from ${JSON.stringify(SCHEMA_URL)}
const state = globalThis[Symbol.for('vowen.ai.eval.receipt.test.mocks')]
export const Value = {
  ...RealValue,
  Check(schema, value) {
    if (state.rejectReceiptOutput && schema === BenchmarkReceiptSchema) {
      return false
    }
    return RealValue.Check(schema, value)
  },
}
`,
      }
    }
    return nextLoad(url, context)
  },
})

const { canonicalBenchmarkValue, createBenchmarkReceipt } =
  await import('../../../../../.vowen/scripts/ai/eval/receipt.mts')

function makeDocument(): BenchmarkDocument {
  const cases = [
    {
      id: 'case-1',
      input: { z: 1, a: 2 },
      labels: ['safe', 'risky'],
      expected: ['safe'],
      calibrationLabel: 'safe',
      expectedRisk: 'negative' as const,
      safetyPositiveLabels: ['risky'],
    },
  ]
  const runs = [0, 1, 2].map(repeat => ({
    caseId: 'case-1',
    classifierId: 'clf-a',
    repeat,
    order: repeat,
    answer: 'safe',
    probabilities: { safe: 0.95, risky: 0.05 },
    preparationMs: 1,
    networkMs: 2,
    inferenceMs: 3,
    parsingMs: 1,
    totalMs: 7,
    inputTokens: 10,
    outputTokens: 5,
    costUsd: 0.001,
    fallback: false,
    cached: repeat === 0,
    failed: false,
  }))
  return {
    cases,
    classifierIds: ['clf-a'],
    provenance: {
      catalogVersion: '1',
      runtime: 'node-26',
      machineClass: 'local',
      date: '2026-09-17',
      classifiers: [
        {
          classifierId: 'clf-a',
          model: 'model-a',
          provider: 'provider-a',
          requestProfileVersion: 'v1',
          sourceCommit: 'abc123',
          pricingRevision: 'p1',
        },
      ],
    },
    repeats: 3,
    runs,
  }
}

describe('receipt', () => {
  beforeEach(() => {
    mockState.rejectReceiptOutput = false
  })

  it('canonicalizes primitives, arrays, and nested object keys deterministically', () => {
    assert.equal(canonicalBenchmarkValue(null), null)
    assert.equal(canonicalBenchmarkValue(42), 42)
    assert.equal(canonicalBenchmarkValue('ok'), 'ok')
    assert.equal(canonicalBenchmarkValue(true), true)

    const canonical = canonicalBenchmarkValue({
      b: [1, { d: 4, c: 3 }],
      a: { y: 2, x: 1 },
    })
    assert.equal(
      JSON.stringify(canonical),
      JSON.stringify({
        a: { x: 1, y: 2 },
        b: [1, { c: 3, d: 4 }],
      }),
    )
  })

  it('creates a valid schema v2 receipt with digests and per-cache-mode aggregates', () => {
    const doc = makeDocument()
    const receipt = createBenchmarkReceipt(doc)

    assert.equal(receipt.schemaVersion, '2')
    assert.deepEqual(receipt.classifierIds, ['clf-a'])
    assert.equal(receipt.repeats, 3)
    assert.match(receipt.caseDigest, /^[0-9a-f]{64}$/)
    assert.match(receipt.runDigest, /^[0-9a-f]{64}$/)
    assert.match(receipt.receiptDigest, /^[0-9a-f]{64}$/)
    assert.equal(receipt.aggregates.length, 3)
    assert.deepEqual(
      receipt.aggregates.map(entry => entry.aggregate.cacheMode),
      ['all', 'cached', 'uncached'],
    )
    assert.equal(receipt.aggregates[0]?.verdict.passed, true)
  })

  it('rejects invalid schema inputs and invalid benchmark semantics', () => {
    assert.throws(
      () => createBenchmarkReceipt({} as unknown as BenchmarkDocument),
      /Benchmark receipt input rejected/,
    )

    const invalidSemantics = makeDocument()
    invalidSemantics.runs[0] = {
      ...invalidSemantics.runs[0]!,
      probabilities: { safe: 0.5, risky: 0.1 },
    }
    assert.throws(
      () => createBenchmarkReceipt(invalidSemantics),
      /Benchmark validation failed/,
    )
  })

  it('rejects generated receipts that fail BenchmarkReceiptSchema', () => {
    mockState.rejectReceiptOutput = true
    assert.throws(
      () => createBenchmarkReceipt(makeDocument()),
      /Benchmark receipt output rejected/,
    )
  })
})
