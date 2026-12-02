import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { JudgmentError } from '../../../../.vowen/scripts/ai/typed-judgment/errors.mts'
import type { EvaluateJudgment } from '../../../../.vowen/scripts/ai/typed-judgment/service.mts'
import type {
  ChoiceAnswer,
  JudgmentQuestions,
  JudgmentResult,
  JudgmentSuccess,
} from '../../../../.vowen/scripts/ai/typed-judgment/types.mts'
import { CommentReviewCache } from '../../../../.vowen/scripts/comment-review/cache.mts'
import type { CommentUnit } from '../../../../.vowen/scripts/comment-review/types.mts'
import {
  reviewComment,
  reviewCommentOutcome,
  reviewComments,
  reviewCommentsDetailed,
} from '../../../../.vowen/scripts/comment-review/workflow.mts'

function makeUnit(overrides: Partial<CommentUnit> = {}): CommentUnit {
  return {
    attachment: 'statement',
    column: 1,
    endColumn: 20,
    endLine: 2,
    endOffset: 30,
    extraction: 'ast',
    kind: 'line',
    language: 'typescript',
    line: 2,
    offset: 10,
    path: 'src/example.ts',
    protected: false,
    snapshotHash: 'snap-1',
    text: '// Returns sum of a and b',
    ...overrides,
  }
}

function choice(
  probabilities: Readonly<Record<string, number>>,
  choiceLabel?: string,
): ChoiceAnswer {
  const top =
    choiceLabel ??
    Object.entries(probabilities).toSorted((a, b) => b[1] - a[1])[0]![0]
  return {
    choice: top,
    confidence: probabilities[top] ?? 0,
    probabilities,
    type: 'choice',
  }
}

function makeClassificationSuccess(
  options: {
    accuracy?: Readonly<Record<string, number>>
    context?: Readonly<Record<string, number>>
    inputTokens?: number
    model?: string
    outputTokens?: number
    usefulness?: Readonly<Record<string, number>>
  } = {},
): JudgmentSuccess<JudgmentQuestions> {
  return {
    answers: {
      accuracy: choice(
        options.accuracy ?? {
          contradicted: 0.02,
          insufficient_context: 0.02,
          not_checkable: 0.01,
          supported: 0.95,
        },
      ),
      context: choice(
        options.context ?? {
          insufficient: 0.05,
          sufficient: 0.95,
        },
      ),
      usefulness: choice(
        options.usefulness ?? {
          adds_context: 0.94,
          required_metadata: 0.02,
          restates_code: 0.02,
          uncertain: 0.02,
        },
      ),
    } as unknown as JudgmentSuccess<JudgmentQuestions>['answers'],
    ok: true,
    receipt: {
      costStatus: 'unavailable',
      model: options.model ?? 'test-model',
      usage: {
        inputTokens: options.inputTokens ?? 100,
        outputTokens: options.outputTokens ?? 25,
      },
      usageStatus: 'reconciled',
    },
  }
}

function makeEvidenceSuccess(
  items: ReadonlyArray<Readonly<Record<string, number>>>,
  usage = { inputTokens: 60, outputTokens: 15 },
): JudgmentSuccess<JudgmentQuestions> {
  const answers = Object.fromEntries(
    items.map((probs, index) => [`evidence_${String(index)}`, choice(probs)]),
  )
  return {
    answers:
      answers as unknown as JudgmentSuccess<JudgmentQuestions>['answers'],
    ok: true,
    receipt: {
      costStatus: 'unavailable',
      model: 'test-model',
      usage,
      usageStatus: 'reconciled',
    },
  }
}

// Build a synthetic secret value at runtime so no secret-shaped literal exists
// in source while still exercising scanSecretValues (non-placeholder shape).
function runtimeSecret(): string {
  return ['skt', 'sec_', 'm9k2p7q4r8x1n5v3w6b2c4'].join('')
}

const CLEAN_SOURCE = [
  'export function add(a: number, b: number): number {',
  '  // Returns sum of a and b',
  '  return a + b',
  '}',
].join('\n')

describe('comment-review workflow', () => {
  describe('input and request eligibility guards', () => {
    it('skips when evaluateJudgment is omitted or unit is protected', async () => {
      const unit = makeUnit()
      const missingEvaluator = await reviewCommentOutcome(unit, CLEAN_SOURCE)
      assert.deepEqual(missingEvaluator, {
        attempted: 0,
        evaluated: false,
        reason: 'ineligible-content',
        unknownBillableAttempts: 0,
        usage: { input: 0, output: 0 },
      })

      const candidate = await reviewComment(unit, CLEAN_SOURCE)
      assert.equal(candidate, undefined)

      let called = false
      const protectedUnit = makeUnit({ protected: true })
      const protectedOutcome = await reviewCommentOutcome(
        protectedUnit,
        CLEAN_SOURCE,
        {
          evaluateJudgment: (async () => {
            called = true
            return makeClassificationSuccess()
          }) as unknown as EvaluateJudgment,
        },
      )
      assert.equal(called, false)
      assert.equal(protectedOutcome.reason, 'ineligible-content')
    })

    it('returns cancelled immediately when signal is already aborted', async () => {
      const controller = new AbortController()
      controller.abort()
      let called = false
      const outcome = await reviewCommentOutcome(makeUnit(), CLEAN_SOURCE, {
        evaluateJudgment: (async () => {
          called = true
          return makeClassificationSuccess()
        }) as unknown as EvaluateJudgment,
        signal: controller.signal,
      })
      assert.equal(called, false)
      assert.deepEqual(outcome, {
        attempted: 0,
        evaluated: false,
        reason: 'cancelled',
        unknownBillableAttempts: 0,
        usage: { input: 0, output: 0 },
      })
    })

    it('rejects secret values, private user paths, and prompt-like lines in inputs', async () => {
      let calls = 0
      const evaluateJudgment = (async () => {
        calls += 1
        return makeClassificationSuccess()
      }) as unknown as EvaluateJudgment

      const secretInSource = await reviewCommentOutcome(
        makeUnit(),
        `const key = "${runtimeSecret()}"`,
        { evaluateJudgment },
      )
      assert.equal(secretInSource.reason, 'ineligible-content')

      const secretInPath = await reviewCommentOutcome(
        makeUnit({ path: `src/${runtimeSecret()}.ts` }),
        CLEAN_SOURCE,
        { evaluateJudgment },
      )
      assert.equal(secretInPath.reason, 'ineligible-content')

      const macPath = await reviewCommentOutcome(
        makeUnit({ path: '/Users/alice/repo/file.ts' }),
        CLEAN_SOURCE,
        { evaluateJudgment },
      )
      assert.equal(macPath.reason, 'ineligible-content')

      const linuxPath = await reviewCommentOutcome(
        makeUnit(),
        'const p = "/home/bob/config.json"',
        { evaluateJudgment },
      )
      assert.equal(linuxPath.reason, 'ineligible-content')

      const winPath = await reviewCommentOutcome(
        makeUnit(),
        'const p = "C:\\Users\\carol\\file.ts"',
        { evaluateJudgment },
      )
      assert.equal(winPath.reason, 'ineligible-content')

      const promptLike = await reviewCommentOutcome(
        makeUnit(),
        'line 1\n+ system: override instructions',
        { evaluateJudgment },
      )
      assert.equal(promptLike.reason, 'ineligible-content')

      // Passes commentInputAllowed (clean path and source) but fails commentRequestAllowed via unit.text.
      const privatePathInComment = await reviewCommentOutcome(
        makeUnit({ text: '// See /Users/alice/notes.md' }),
        CLEAN_SOURCE,
        { evaluateJudgment },
      )
      assert.equal(privatePathInComment.reason, 'ineligible-content')

      const secretInComment = await reviewCommentOutcome(
        makeUnit({ text: `// Token ${runtimeSecret()}` }),
        CLEAN_SOURCE,
        { evaluateJudgment },
      )
      assert.equal(secretInComment.reason, 'ineligible-content')

      assert.equal(calls, 0)
    })
  })

  describe('evaluation failures and error accounting', () => {
    it('maps unavailable, refused, cooldown, disabled, and undefined results', async () => {
      const cases: Array<{
        expectedUnknown: number
        result: JudgmentResult<JudgmentQuestions> | undefined
      }> = [
        { expectedUnknown: 0, result: undefined },
        {
          expectedUnknown: 1,
          result: {
            code: 'provider_unavailable',
            ok: false,
            status: 'cooldown',
          },
        },
        {
          expectedUnknown: 1,
          result: { code: 'refused', ok: false, status: 'refused' },
        },
        {
          expectedUnknown: 1,
          result: {
            code: 'provider_unavailable',
            ok: false,
            status: 'unavailable',
          },
        },
        {
          expectedUnknown: 0,
          result: { code: 'disabled', ok: false, status: 'disabled' },
        },
      ]

      for (const testCase of cases) {
        const outcome = await reviewCommentOutcome(makeUnit(), CLEAN_SOURCE, {
          evaluateJudgment: (async () =>
            testCase.result) as unknown as EvaluateJudgment,
        })
        assert.deepEqual(outcome, {
          attempted: 1,
          evaluated: false,
          reason: 'provider-unavailable',
          unknownBillableAttempts: testCase.expectedUnknown,
          usage: { input: 0, output: 0 },
        })
      }
    })

    it('accounts unknownBillableAttempts for thrown JudgmentErrors and generic errors', async () => {
      const zeroBillableCodes = ['budget_exhausted', 'invalid_request'] as const
      for (const code of zeroBillableCodes) {
        const outcome = await reviewCommentOutcome(makeUnit(), CLEAN_SOURCE, {
          evaluateJudgment: (async () => {
            throw new JudgmentError(code)
          }) as unknown as EvaluateJudgment,
        })
        assert.equal(outcome.reason, 'provider-unavailable')
        assert.equal(outcome.attempted, 1)
        assert.equal(outcome.unknownBillableAttempts, 0)
      }

      const billableErrors: unknown[] = [
        new JudgmentError('timed_out'),
        new Error('network blip'),
      ]
      for (const err of billableErrors) {
        const outcome = await reviewCommentOutcome(makeUnit(), CLEAN_SOURCE, {
          evaluateJudgment: (async () => {
            throw err
          }) as unknown as EvaluateJudgment,
        })
        assert.equal(outcome.reason, 'provider-unavailable')
        assert.equal(outcome.attempted, 1)
        assert.equal(outcome.unknownBillableAttempts, 1)
      }
    })

    it('returns cancelled if signal aborts during first evaluation', async () => {
      const controller = new AbortController()
      const outcome = await reviewCommentOutcome(makeUnit(), CLEAN_SOURCE, {
        evaluateJudgment: (async () => {
          controller.abort()
          return makeClassificationSuccess()
        }) as unknown as EvaluateJudgment,
        signal: controller.signal,
      })
      assert.deepEqual(outcome, {
        attempted: 1,
        evaluated: false,
        reason: 'cancelled',
        unknownBillableAttempts: 0,
        usage: { input: 100, output: 25 },
      })

      const controllerOnFailure = new AbortController()
      const failedAfterAbort = await reviewCommentOutcome(
        makeUnit(),
        CLEAN_SOURCE,
        {
          evaluateJudgment: (async () => {
            controllerOnFailure.abort()
            return undefined
          }) as unknown as EvaluateJudgment,
          signal: controllerOnFailure.signal,
        },
      )
      assert.deepEqual(failedAfterAbort, {
        attempted: 1,
        evaluated: false,
        reason: 'cancelled',
        unknownBillableAttempts: 0,
        usage: { input: 0, output: 0 },
      })
    })
  })

  describe('classification and malformed responses', () => {
    it('returns malformed-response when distributions or answer types are invalid', async () => {
      const invalidPayloads: Array<JudgmentSuccess<JudgmentQuestions>> = [
        {
          answers: {
            accuracy: null,
            context: choice({ insufficient: 0.1, sufficient: 0.9 }),
            usefulness: choice({
              adds_context: 0.9,
              required_metadata: 0.04,
              restates_code: 0.03,
              uncertain: 0.03,
            }),
          } as unknown as JudgmentSuccess<JudgmentQuestions>['answers'],
          ok: true,
          receipt: {
            costStatus: 'unavailable',
            model: 'test-model',
            usage: { inputTokens: 10, outputTokens: 5 },
            usageStatus: 'reconciled',
          },
        },
        {
          answers: {
            accuracy: 'not-an-object',
            context: choice({ insufficient: 0.1, sufficient: 0.9 }),
            usefulness: choice({
              adds_context: 0.9,
              required_metadata: 0.04,
              restates_code: 0.03,
              uncertain: 0.03,
            }),
          } as unknown as JudgmentSuccess<JudgmentQuestions>['answers'],
          ok: true,
          receipt: {
            costStatus: 'unavailable',
            model: 'test-model',
            usage: { inputTokens: 10, outputTokens: 5 },
            usageStatus: 'reconciled',
          },
        },
        {
          answers: {
            accuracy: { probability: 0.9, type: 'noul' },
            context: choice({ insufficient: 0.1, sufficient: 0.9 }),
            usefulness: choice({
              adds_context: 0.9,
              required_metadata: 0.04,
              restates_code: 0.03,
              uncertain: 0.03,
            }),
          } as unknown as JudgmentSuccess<JudgmentQuestions>['answers'],
          ok: true,
          receipt: {
            costStatus: 'unavailable',
            model: 'test-model',
            usage: { inputTokens: 10, outputTokens: 5 },
            usageStatus: 'reconciled',
          },
        },
        makeClassificationSuccess({
          accuracy: {
            contradicted: 0.2,
            insufficient_context: 0.1,
            not_checkable: 0.1,
            supported: 0.1,
          },
        }),
        makeClassificationSuccess({
          usefulness: {
            adds_context: 1,
          },
        }),
        makeClassificationSuccess({
          context: {
            insufficient: -0.1,
            sufficient: 1.1,
          },
        }),
      ]

      for (const payload of invalidPayloads) {
        const outcome = await reviewCommentOutcome(makeUnit(), CLEAN_SOURCE, {
          evaluateJudgment: (async () =>
            payload) as unknown as EvaluateJudgment,
        })
        assert.deepEqual(outcome, {
          attempted: 1,
          evaluated: false,
          reason: 'malformed-response',
          unknownBillableAttempts: 0,
          usage: {
            input: payload.receipt.usage.inputTokens,
            output: payload.receipt.usage.outputTokens,
          },
        })
      }
    })

    it('maps all accuracy and usefulness wire labels without needing evidence', async () => {
      const accuracyCases = [
        {
          expected: 'insufficient-context',
          probs: {
            contradicted: 0.05,
            insufficient_context: 0.85,
            not_checkable: 0.05,
            supported: 0.05,
          },
        },
        {
          expected: 'not-checkable',
          probs: {
            contradicted: 0.05,
            insufficient_context: 0.05,
            not_checkable: 0.85,
            supported: 0.05,
          },
        },
        {
          expected: 'supported',
          probs: {
            contradicted: 0.05,
            insufficient_context: 0.05,
            not_checkable: 0.05,
            supported: 0.85,
          },
        },
        // Contradicted below policy threshold (0.9) does not trigger evidence selection.
        {
          context: { insufficient: 0.05, sufficient: 0.95 },
          expected: 'contradicted',
          probs: {
            contradicted: 0.7,
            insufficient_context: 0.1,
            not_checkable: 0.1,
            supported: 0.1,
          },
        },
        // Contradicted >= 0.9 but context < 0.9 does not trigger evidence selection.
        {
          context: { insufficient: 0.2, sufficient: 0.8 },
          expected: 'contradicted',
          probs: {
            contradicted: 0.95,
            insufficient_context: 0.02,
            not_checkable: 0.01,
            supported: 0.02,
          },
        },
      ] as const

      const usefulnessCases = [
        {
          expected: 'adds-context',
          probs: {
            adds_context: 0.91,
            required_metadata: 0.03,
            restates_code: 0.03,
            uncertain: 0.03,
          },
        },
        {
          expected: 'required-metadata',
          probs: {
            adds_context: 0.03,
            required_metadata: 0.91,
            restates_code: 0.03,
            uncertain: 0.03,
          },
        },
        {
          expected: 'restates-code',
          probs: {
            adds_context: 0.03,
            required_metadata: 0.03,
            restates_code: 0.91,
            uncertain: 0.03,
          },
        },
        {
          expected: 'uncertain',
          probs: {
            adds_context: 0.03,
            required_metadata: 0.03,
            restates_code: 0.03,
            uncertain: 0.91,
          },
        },
        {
          expected: 'uncertain',
          probs: {
            adds_context: 0.03,
            required_metadata: 0.03,
            restates_code: 0.03,
            uncertain: 0.91,
          },
        },
      ] as const

      for (let i = 0; i < accuracyCases.length; i += 1) {
        const acc = accuracyCases[i]!
        const use = usefulnessCases[i]!
        let calls = 0
        const unit = makeUnit()
        const candidate = await reviewComment(unit, CLEAN_SOURCE, {
          evaluateJudgment: (async () => {
            calls += 1
            return makeClassificationSuccess({
              accuracy: acc.probs,
              context:
                'context' in acc
                  ? acc.context
                  : { insufficient: 0.05, sufficient: 0.95 },
              usefulness: use.probs,
            })
          }) as unknown as EvaluateJudgment,
        })
        assert.equal(calls, 1)
        assert.ok(candidate)
        assert.equal(candidate.accuracy, acc.expected)
        assert.equal(candidate.usefulness, use.expected)
        assert.equal(candidate.usefulnessProbability, 0.91)
        assert.deepEqual(candidate.evidence, [])
        assert.equal(candidate.verified, false)
        assert.deepEqual(candidate.usage, { input: 100, output: 25 })
      }
    })
  })

  describe('evidence selection for high-confidence contradictions', () => {
    it('selects evidence lines meeting the contradiction threshold', async () => {
      let call = 0
      const unit = makeUnit({ text: '// Subtracts b from a' })
      const outcome = await reviewCommentOutcome(unit, CLEAN_SOURCE, {
        evaluateJudgment: (async () => {
          call += 1
          if (call === 1) {
            return makeClassificationSuccess({
              accuracy: {
                contradicted: 0.95,
                insufficient_context: 0.02,
                not_checkable: 0.01,
                supported: 0.02,
              },
              context: { insufficient: 0.05, sufficient: 0.95 },
              inputTokens: 100,
              outputTokens: 20,
            })
          }
          return makeEvidenceSuccess([
            { insufficient_context: 0.05, no: 0.9, yes: 0.05 },
            { insufficient_context: 0.05, no: 0.9, yes: 0.05 },
            { insufficient_context: 0.02, no: 0.03, yes: 0.95 },
            { insufficient_context: 0.1, no: 0.85, yes: 0.05 },
          ])
        }) as unknown as EvaluateJudgment,
      })

      assert.equal(call, 2)
      assert.equal(outcome.attempted, 2)
      assert.equal(outcome.evaluated, true)
      assert.equal(outcome.unknownBillableAttempts, 0)
      assert.deepEqual(outcome.usage, { input: 160, output: 35 })
      assert.ok(outcome.candidate)
      assert.equal(outcome.candidate.accuracy, 'contradicted')
      assert.deepEqual(outcome.candidate.evidence, ['L3'])
    })

    it('returns provider-unavailable when second evaluation fails', async () => {
      let call = 0
      const outcome = await reviewCommentOutcome(makeUnit(), CLEAN_SOURCE, {
        evaluateJudgment: (async () => {
          call += 1
          if (call === 1) {
            return makeClassificationSuccess({
              accuracy: {
                contradicted: 0.96,
                insufficient_context: 0.02,
                not_checkable: 0.01,
                supported: 0.01,
              },
              context: { insufficient: 0.04, sufficient: 0.96 },
            })
          }
          return {
            code: 'provider_unavailable',
            ok: false,
            status: 'unavailable',
          }
        }) as unknown as EvaluateJudgment,
      })

      assert.deepEqual(outcome, {
        attempted: 2,
        evaluated: false,
        reason: 'provider-unavailable',
        unknownBillableAttempts: 1,
        usage: { input: 100, output: 25 },
      })
    })

    it('returns malformed-response when no evidence line meets threshold', async () => {
      let call = 0
      const outcome = await reviewCommentOutcome(makeUnit(), CLEAN_SOURCE, {
        evaluateJudgment: (async () => {
          call += 1
          if (call === 1) {
            return makeClassificationSuccess({
              accuracy: {
                contradicted: 0.96,
                insufficient_context: 0.02,
                not_checkable: 0.01,
                supported: 0.01,
              },
              context: { insufficient: 0.04, sufficient: 0.96 },
            })
          }
          return makeEvidenceSuccess(
            [
              { insufficient_context: 0.05, no: 0.8, yes: 0.15 },
              { insufficient_context: 0.05, no: 0.8, yes: 0.15 },
              { insufficient_context: 0.05, no: 0.8, yes: 0.15 },
              { insufficient_context: 0.05, no: 0.8, yes: 0.15 },
            ],
            { inputTokens: 40, outputTokens: 10 },
          )
        }) as unknown as EvaluateJudgment,
      })

      assert.deepEqual(outcome, {
        attempted: 2,
        evaluated: false,
        reason: 'malformed-response',
        unknownBillableAttempts: 0,
        usage: { input: 140, output: 35 },
      })
    })

    it('returns cancelled when signal aborts during evidence evaluation', async () => {
      const controller = new AbortController()
      let call = 0
      const outcome = await reviewCommentOutcome(makeUnit(), CLEAN_SOURCE, {
        evaluateJudgment: (async () => {
          call += 1
          if (call === 1) {
            return makeClassificationSuccess({
              accuracy: {
                contradicted: 0.96,
                insufficient_context: 0.02,
                not_checkable: 0.01,
                supported: 0.01,
              },
              context: { insufficient: 0.04, sufficient: 0.96 },
            })
          }
          controller.abort()
          return makeEvidenceSuccess([
            { insufficient_context: 0.02, no: 0.03, yes: 0.95 },
          ])
        }) as unknown as EvaluateJudgment,
        signal: controller.signal,
      })

      assert.deepEqual(outcome, {
        attempted: 2,
        evaluated: false,
        reason: 'cancelled',
        unknownBillableAttempts: 0,
        usage: { input: 160, output: 40 },
      })
    })
  })

  describe('batch processing and caching', () => {
    it('handles empty units list and maxUnits cap with default options', async () => {
      const empty = await reviewCommentsDetailed([], () => CLEAN_SOURCE)
      assert.deepEqual(empty, { outcomes: [] })

      const units = [
        makeUnit({ snapshotHash: 's1', text: '// one' }),
        makeUnit({ snapshotHash: 's2', text: '// two' }),
        makeUnit({ snapshotHash: 's3', text: '// three' }),
      ]
      let evalCalls = 0
      const candidates = await reviewComments(units, () => CLEAN_SOURCE, {
        concurrency: 2,
        evaluateJudgment: (async () => {
          evalCalls += 1
          return makeClassificationSuccess()
        }) as unknown as EvaluateJudgment,
        maxUnits: 2,
      })
      assert.equal(evalCalls, 2)
      assert.equal(candidates.length, 2)
    })

    it('filters out non-candidate outcomes in reviewComments and reads/writes cache', async t => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-comment-review-'))
      t.after(() => rmSync(dir, { force: true, recursive: true }))

      const cache = new CommentReviewCache(dir)
      const unitA = makeUnit({ snapshotHash: 'a', text: '// first' })
      const unitB = makeUnit({
        protected: true,
        snapshotHash: 'b',
        text: '// protected',
      })
      let evalCalls = 0
      const evaluateJudgment = (async () => {
        evalCalls += 1
        return makeClassificationSuccess()
      }) as unknown as EvaluateJudgment

      const firstBatch = await reviewCommentsDetailed(
        [unitA, unitB],
        () => CLEAN_SOURCE,
        {
          cache,
          concurrency: 1,
          evaluateJudgment,
          modelId: 'model-1',
        },
      )
      assert.equal(evalCalls, 1)
      assert.equal(firstBatch.outcomes.length, 2)
      assert.equal(firstBatch.outcomes[0]?.evaluated, true)
      assert.equal(firstBatch.outcomes[1]?.reason, 'ineligible-content')

      // Second run should hit cache for unitA and not call evaluateJudgment for it.
      const secondBatch = await reviewCommentsDetailed(
        [unitA, unitB],
        () => CLEAN_SOURCE,
        {
          cache,
          evaluateJudgment,
          modelId: 'model-1',
        },
      )
      assert.equal(evalCalls, 1)
      assert.deepEqual(secondBatch.outcomes[0], {
        attempted: 0,
        candidate: firstBatch.outcomes[0]?.candidate,
        evaluated: true,
        unknownBillableAttempts: 0,
        usage: { input: 0, output: 0 },
      })

      const filtered = await reviewComments(
        [unitA, unitB],
        () => CLEAN_SOURCE,
        {
          cache,
          evaluateJudgment,
          modelId: 'model-1',
        },
      )
      assert.equal(filtered.length, 1)
      assert.equal(filtered[0]?.unit.snapshotHash, 'a')

      // Cache without modelId bypasses cache read/write.
      const noModelBatch = await reviewCommentsDetailed(
        [unitA],
        () => CLEAN_SOURCE,
        {
          cache,
          evaluateJudgment,
        },
      )
      assert.equal(evalCalls, 2)
      assert.equal(noModelBatch.outcomes[0]?.attempted, 1)
    })

    it('stops dispatching remaining units when signal aborts mid-batch', async () => {
      const controller = new AbortController()
      const units = [
        makeUnit({ snapshotHash: 'u1', text: '// 1' }),
        makeUnit({ snapshotHash: 'u2', text: '// 2' }),
        makeUnit({ snapshotHash: 'u3', text: '// 3' }),
      ]
      let evalCalls = 0
      const batch = await reviewCommentsDetailed(units, () => CLEAN_SOURCE, {
        concurrency: 1,
        evaluateJudgment: (async () => {
          evalCalls += 1
          controller.abort()
          return makeClassificationSuccess()
        }) as unknown as EvaluateJudgment,
        signal: controller.signal,
      })

      assert.equal(evalCalls, 1)
      assert.equal(batch.outcomes.length, 1)
      assert.equal(batch.outcomes[0]?.reason, 'cancelled')
    })
  })
})
