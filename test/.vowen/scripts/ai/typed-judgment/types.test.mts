import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import '../../../../../.vowen/scripts/ai/typed-judgment/types.mts'
import type {
  ChoiceAnswer,
  ChoiceQuestion,
  JudgmentAnswer,
  JudgmentAnswers,
  JudgmentErrorCode,
  JudgmentEvaluationOptions,
  JudgmentJson,
  JudgmentProfile,
  JudgmentProfileName,
  JudgmentProvenance,
  JudgmentProviderResponse,
  JudgmentQuestion,
  JudgmentQuestionKey,
  JudgmentQuestions,
  JudgmentReceipt,
  JudgmentRequest,
  JudgmentResult,
  JudgmentSuccess,
  JudgmentTransport,
  JudgmentTransportRequest,
  JudgmentUnavailable,
  JudgmentUsage,
  NoulAnswer,
  NoulQuestion,
  ScoreAnswer,
  ScoreLevel,
  ScoreQuestion,
} from '../../../../../.vowen/scripts/ai/typed-judgment/types.mts'

describe('typed-judgment/types', () => {
  it('supports noul, choice, and score question and answer shapes', () => {
    const noulQuestion: NoulQuestion = {
      criteria: {
        false: 'The change does not touch configuration files.',
        true: 'The change modifies configuration files.',
      },
      instructions: 'Determine whether configuration files changed.',
      statePaths: ['diff.files'],
      type: 'noul',
    }
    const choiceQuestion: ChoiceQuestion<{
      readonly bug: string
      readonly feature: string
    }> = {
      criteria: {
        bug: 'Fixes a defect in existing behavior.',
        feature: 'Adds new user-facing capability.',
      },
      instructions: 'Classify the intent of the change.',
      openSet: undefined,
      statePaths: ['commit.message'],
      type: 'choice',
    }
    const levels = [
      { label: 'low', score: 0, situation: 'Minimal risk.' },
      { label: 'high', score: 1, situation: 'Significant risk.' },
    ] as const satisfies readonly ScoreLevel[]
    const scoreQuestion: ScoreQuestion<typeof levels> = {
      instructions: 'Assess the rollout risk.',
      levels,
      statePaths: ['diff.summary'],
      type: 'score',
    }

    const questions = {
      ['has_config' as JudgmentQuestionKey]: noulQuestion,
      ['kind' as JudgmentQuestionKey]: choiceQuestion,
      ['risk' as JudgmentQuestionKey]: scoreQuestion,
    } satisfies JudgmentQuestions

    const allQuestions: readonly JudgmentQuestion[] = [
      noulQuestion,
      choiceQuestion,
      scoreQuestion,
    ]
    assert.equal(allQuestions.length, 3)

    const noulAnswer: JudgmentAnswer<typeof noulQuestion> = {
      probability: 0.9,
      type: 'noul',
    } satisfies NoulAnswer
    const choiceAnswer: JudgmentAnswer<typeof choiceQuestion> = {
      choice: 'bug',
      confidence: 0.85,
      probabilities: { bug: 0.85, feature: 0.15 },
      type: 'choice',
    } satisfies ChoiceAnswer<'bug' | 'feature'>
    const scoreAnswer: JudgmentAnswer<typeof scoreQuestion> = {
      confidence: 0.8,
      score: 0.2,
      type: 'score',
      weights: { high: 0.2, low: 0.8 },
    } satisfies ScoreAnswer<'low' | 'high'>

    const answers: JudgmentAnswers<typeof questions> = {
      ['has_config' as JudgmentQuestionKey]: noulAnswer,
      ['kind' as JudgmentQuestionKey]: choiceAnswer,
      ['risk' as JudgmentQuestionKey]: scoreAnswer,
    }
    assert.equal(answers['has_config' as JudgmentQuestionKey].type, 'noul')
    assert.equal(answers['kind' as JudgmentQuestionKey].choice, 'bug')
    assert.equal(answers['risk' as JudgmentQuestionKey].score, 0.2)
  })

  it('models request, transport, receipt, and result contracts', async () => {
    const profile: JudgmentProfileName = 'hook-v1'
    const provenance: JudgmentProvenance = 'hook'
    const jsonValue: JudgmentJson = {
      active: true,
      count: 2,
      items: ['a', 'b'],
      label: 'example',
    }
    const profileSpec: JudgmentProfile = {
      deadlineMs: 750,
      maxAttempts: 1,
      maxQuestions: 16,
      maxStateBytes: 16_384,
    }
    const questions = {
      ['ready' as JudgmentQuestionKey]: {
        instructions: 'Determine whether the state is ready.',
        statePaths: ['active'],
        type: 'noul',
      },
    } as const satisfies JudgmentQuestions

    const request: JudgmentRequest<typeof questions> = {
      profile,
      provenance,
      questions,
      revision: 'rev_1',
      state: jsonValue,
    }
    const evaluationOptions: JudgmentEvaluationOptions = {
      signal: AbortSignal.abort(),
    }
    assert.equal(profileSpec.maxAttempts, 1)
    assert.equal(request.profile, 'hook-v1')
    assert.equal(evaluationOptions.signal?.aborted, true)

    const usage: JudgmentUsage = { inputTokens: 10, outputTokens: 5 }
    const receipt: JudgmentReceipt = {
      costStatus: 'unavailable',
      model: 'jev-1.13.0',
      providerRequestId: 'req-123',
      usage,
      usageStatus: 'reconciled',
    }
    const success: JudgmentResult<typeof questions> = {
      answers: {
        ['ready' as JudgmentQuestionKey]: { probability: 0.95, type: 'noul' },
      },
      ok: true,
      receipt,
    } satisfies JudgmentSuccess<typeof questions>

    const errorCodes: readonly JudgmentErrorCode[] = [
      'aborted',
      'budget_exhausted',
      'disabled',
      'invalid_request',
      'invalid_response',
      'provider_unavailable',
      'refused',
      'timed_out',
      'unconfigured',
    ]
    const unavailable: JudgmentResult<typeof questions> = {
      code: errorCodes[5],
      ok: false,
      requestId: 'req-456',
      retryAfterMs: 1000,
      status: 'cooldown',
    } satisfies JudgmentUnavailable

    assert.equal(success.ok, true)
    assert.equal(unavailable.ok, false)
    assert.equal(errorCodes.length, 9)

    const transport: JudgmentTransport = async (
      transportRequest: JudgmentTransportRequest,
    ): Promise<JudgmentProviderResponse> => {
      assert.equal(transportRequest.revision, 'rev_1')
      return {
        body: new TextEncoder().encode('{}'),
        headers: new Headers(),
        status: 200,
      }
    }
    const response = await transport({
      body: '{}',
      profile,
      provenance,
      revision: 'rev_1',
      signal: new AbortController().signal,
    })
    assert.equal(response.status, 200)
  })
})
