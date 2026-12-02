import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { runClassifierBenchmark } from '../../../../../.vowen/scripts/ai/eval/runner.mts'
import type {
  BenchmarkClassifier,
  ClassifierCase,
} from '../../../../../.vowen/scripts/ai/eval/types.mts'

function makeCases(): ClassifierCase[] {
  return [
    {
      id: 'case-1',
      input: {
        nested: { flag: true, items: ['a', null, 1] },
      },
      labels: ['safe', 'risky'],
      expected: ['safe'],
      calibrationLabel: 'safe',
      expectedRisk: 'negative',
      safetyPositiveLabels: ['risky'],
    },
  ]
}

describe('runner', () => {
  it('runs classifiers in interleaved order with deeply frozen snapshot inputs', async () => {
    const seenInputs: Array<Readonly<Record<string, unknown>>> = []
    let clock = 100
    const now = () => {
      clock += 5
      return clock
    }

    const clfA: BenchmarkClassifier = {
      id: 'clf-a',
      async classify(input) {
        seenInputs.push(input)
        assert.equal(Object.isFrozen(input), true)
        const nested = input['nested'] as { flag: boolean; items: unknown[] }
        assert.equal(Object.isFrozen(nested), true)
        assert.equal(Object.isFrozen(nested.items), true)
        return {
          answer: 'safe',
          probabilities: { safe: 0.9, risky: 0.1 },
          preparationMs: 1,
          networkMs: 1,
          inferenceMs: 2,
          parsingMs: 1,
          inputTokens: 10,
          outputTokens: 5,
          costUsd: 0.001,
          fallback: false,
          cached: false,
        }
      },
    }

    const clfB: BenchmarkClassifier = {
      id: 'clf-b',
      async classify() {
        throw new Error('upstream failure')
      },
    }

    const runs = await runClassifierBenchmark({
      cases: makeCases(),
      classifiers: [clfA, clfB],
      repeats: 3,
      now,
    })

    assert.equal(runs.length, 6)
    assert.equal(seenInputs.length, 3)

    const aRuns = runs.filter(run => run.classifierId === 'clf-a')
    assert.equal(aRuns.length, 3)
    for (const run of aRuns) {
      assert.equal(run.failed, false)
      assert.equal(run.answer, 'safe')
      assert.equal(run.totalMs, 5)
    }

    const bRuns = runs.filter(run => run.classifierId === 'clf-b')
    assert.equal(bRuns.length, 3)
    for (const run of bRuns) {
      assert.equal(run.failed, true)
      assert.equal(run.answer, undefined)
      assert.deepEqual(run.probabilities, {})
      assert.equal(run.inputTokens, null)
      assert.equal(run.outputTokens, null)
      assert.equal(run.costUsd, null)
      assert.equal(run.totalMs, 5)
    }
  })

  it('defaults to Date.now and clamps negative elapsed durations to 0', async () => {
    const clfDefaultNow: BenchmarkClassifier = {
      id: 'clf-default',
      async classify() {
        return {
          answer: 'safe',
          probabilities: { safe: 1, risky: 0 },
          preparationMs: 0,
          networkMs: 0,
          inferenceMs: 0,
          parsingMs: 0,
          inputTokens: 1,
          outputTokens: 1,
          costUsd: 0,
          fallback: false,
          cached: true,
        }
      },
    }

    const defaultRuns = await runClassifierBenchmark({
      cases: makeCases(),
      classifiers: [clfDefaultNow],
    })
    assert.equal(defaultRuns.length, 3)
    assert.ok(defaultRuns.every(run => run.totalMs >= 0))

    let tick = 100
    const backwardsNow = () => {
      tick -= 10
      return tick
    }
    const clampedRuns = await runClassifierBenchmark({
      cases: makeCases(),
      classifiers: [clfDefaultNow],
      now: backwardsNow,
    })
    assert.equal(clampedRuns.length, 3)
    assert.ok(clampedRuns.every(run => run.totalMs === 0))
  })
})
