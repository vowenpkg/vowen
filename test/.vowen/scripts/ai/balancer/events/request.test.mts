import assert from 'node:assert/strict'
import test from 'node:test'

import { EVENT_JUDGMENT_ACTIONS } from '../../../../../../.vowen/scripts/ai/balancer/events/policy.mts'
import {
  EVENT_JUDGMENT_REVISION,
  EVENT_QUESTION_KEY,
  eventJudgmentRequest,
  requestEventJudgment,
} from '../../../../../../.vowen/scripts/ai/balancer/events/request.mts'
import type { EventJudgmentEvaluator } from '../../../../../../.vowen/scripts/ai/balancer/events/types.mts'
import type {
  ChoiceQuestion,
  JudgmentAnswers,
  JudgmentQuestions,
  JudgmentReceipt,
  JudgmentUnavailable,
} from '../../../../../../.vowen/scripts/ai/typed-judgment/types.mts'

const SAMPLE_RECEIPT: JudgmentReceipt = {
  costStatus: 'unavailable',
  model: 'test-model',
  providerRequestId: 'prov-req-123',
  usage: { inputTokens: 10, outputTokens: 5 },
  usageStatus: 'provider-reported',
}

test('eventJudgmentRequest builds routing-v1 request with filtered criteria for all allowed actions', () => {
  const state = { urgency: 'low', source: 'system' }
  const fullReq = eventJudgmentRequest(EVENT_JUDGMENT_ACTIONS, state)

  assert.equal(fullReq.profile, 'routing-v1')
  assert.equal(fullReq.provenance, 'routing')
  assert.equal(fullReq.revision, EVENT_JUDGMENT_REVISION)
  assert.deepEqual(fullReq.state, state)

  const question = (
    fullReq.questions as unknown as Record<
      string,
      ChoiceQuestion<Readonly<Record<string, string>>>
    >
  )[EVENT_QUESTION_KEY]
  assert.ok(question)
  assert.equal(question.type, 'choice')
  assert.deepEqual(Object.keys(question.criteria), [
    'route_subagent',
    'append_task',
    'queue',
    'wake_orchestrator',
    'human_attention',
  ])
  assert.ok(question.statePaths.includes('urgency'))

  const subsetReq = eventJudgmentRequest(['queue', 'human-attention'], state)
  const subsetQuestion = (
    subsetReq.questions as unknown as Record<
      string,
      ChoiceQuestion<Readonly<Record<string, string>>>
    >
  )[EVENT_QUESTION_KEY]
  assert.ok(subsetQuestion)
  assert.deepEqual(Object.keys(subsetQuestion.criteria), [
    'queue',
    'human_attention',
  ])
})

test('requestEventJudgment passes signal and returns unavailable result when evaluator fails', async () => {
  const controller = new AbortController()
  let seenSignal: AbortSignal | undefined
  const unavailable: JudgmentUnavailable = {
    code: 'budget_exhausted',
    ok: false,
    status: 'cooldown',
  }
  const evaluator: EventJudgmentEvaluator = async (_req, opts) => {
    seenSignal = opts?.signal
    return unavailable
  }

  const res = await requestEventJudgment(
    evaluator,
    ['queue', 'wake-orchestrator'],
    { urgency: 'low' },
    { signal: controller.signal },
  )

  assert.equal(seenSignal, controller.signal)
  assert.deepEqual(res, { ok: false, unavailable })
})

test('requestEventJudgment maps choice probabilities back to EventAction ids and preserves unknown labels', async () => {
  const evaluator: EventJudgmentEvaluator = async () => ({
    ok: true,
    receipt: SAMPLE_RECEIPT,
    answers: {
      [EVENT_QUESTION_KEY]: {
        choice: 'wake_orchestrator',
        confidence: 0.7,
        probabilities: {
          append_task: 0.05,
          human_attention: 0.05,
          queue: 0.1,
          route_subagent: 0.05,
          wake_orchestrator: 0.7,
          custom_label: 0.05,
        },
        type: 'choice',
      },
    } as unknown as JudgmentAnswers<JudgmentQuestions>,
  })

  const res = await requestEventJudgment(evaluator, EVENT_JUDGMENT_ACTIONS, {
    urgency: 'normal',
  })

  assert.equal(res.ok, true)
  assert.equal(res.judgment.requestId, 'prov-req-123')
  assert.deepEqual(
    res.judgment.choices.map(choice => ({
      id: choice.id,
      probability: choice.probability,
    })),
    [
      { id: 'append-task', probability: 0.05 },
      { id: 'human-attention', probability: 0.05 },
      { id: 'queue', probability: 0.1 },
      { id: 'route-subagent', probability: 0.05 },
      { id: 'wake-orchestrator', probability: 0.7 },
      { id: 'custom_label', probability: 0.05 },
    ],
  )
})

test('requestEventJudgment throws when choice answer is missing or wrong answer type', async () => {
  const missingEvaluator: EventJudgmentEvaluator = async () => ({
    ok: true,
    receipt: SAMPLE_RECEIPT,
    answers: {} as JudgmentAnswers<JudgmentQuestions>,
  })

  await assert.rejects(
    () =>
      requestEventJudgment(
        missingEvaluator,
        ['queue', 'wake-orchestrator'],
        {},
      ),
    /Event judgment rejected\..*no choice answer/,
  )

  const noulEvaluator: EventJudgmentEvaluator = async () => ({
    ok: true,
    receipt: SAMPLE_RECEIPT,
    answers: {
      [EVENT_QUESTION_KEY]: {
        probability: 0.8,
        type: 'noul',
      },
    } as unknown as JudgmentAnswers<JudgmentQuestions>,
  })

  await assert.rejects(
    () =>
      requestEventJudgment(noulEvaluator, ['queue', 'wake-orchestrator'], {}),
    /Event judgment rejected\..*no choice answer/,
  )
})
