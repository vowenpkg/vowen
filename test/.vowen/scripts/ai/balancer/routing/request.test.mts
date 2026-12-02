import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createChoiceQuestion,
  requestRoutingJudgment,
  ROUTING_QUESTION_KEY,
  routingChoiceLabels,
  routingJudgmentRequest,
} from '../../../../../../.vowen/scripts/ai/balancer/routing/request.mts'
import { ROUTING_PROFILE_VERSION } from '../../../../../../.vowen/scripts/ai/balancer/routing/types.mts'
import type {
  RoutingCandidate,
  RoutingJudgmentEvaluator,
  TaskDescriptor,
} from '../../../../../../.vowen/scripts/ai/balancer/routing/types.mts'

function sampleCandidates(): RoutingCandidate[] {
  return [
    {
      id: 'opencode:m1',
      harness: { id: 'opencode', probe: 'opencode', hybrid: true },
      model: {
        id: 'm1',
        provider: 'fireworks-ai',
        catalogPriority: 0,
        suitable: 'fast text',
        unsuitable: 'browser',
        allowedHarnesses: ['opencode'],
        requiredCapabilities: ['read'],
      },
    },
    {
      id: 'codex:m2',
      harness: { id: 'codex', probe: 'codex', hybrid: false },
      model: {
        id: 'm2',
        provider: 'openai',
        catalogPriority: 1,
        suitable: 'deep code',
        unsuitable: 'short reads',
        allowedHarnesses: ['codex'],
        requiredCapabilities: ['read'],
      },
    },
  ]
}

function sampleTask(): TaskDescriptor {
  return {
    category: 'review',
    access: 'read',
    capabilities: ['read'],
    network: 'forbidden',
    breadth: 'one-file',
    duration: 'short',
    context: 'small',
    taskClass: 'mechanical',
    reversibility: 'reversible',
    blastRadius: 'local',
    repositoryRules: true,
    independentAuthorship: false,
  }
}

test('routingChoiceLabels maps candidate indexes to candidate ids', () => {
  const labels = routingChoiceLabels(sampleCandidates())
  assert.deepEqual(
    [...labels.entries()],
    [
      ['candidate_0', 'opencode:m1'],
      ['candidate_1', 'codex:m2'],
    ],
  )
})

test('createChoiceQuestion and routingJudgmentRequest build valid typed judgment request', () => {
  const question = createChoiceQuestion('Pick one', {
    a: 'first',
    b: 'second',
  })
  assert.equal(question.type, 'choice')
  assert.deepEqual({ ...question.criteria }, { a: 'first', b: 'second' })

  const task = sampleTask()
  const req = routingJudgmentRequest(task, sampleCandidates())
  assert.equal(req.profile, 'routing-v1')
  assert.equal(req.provenance, 'routing')
  assert.equal(req.revision, ROUTING_PROFILE_VERSION)
  assert.deepEqual(req.state, {
    access: task.access,
    blastRadius: task.blastRadius,
    breadth: task.breadth,
    capabilities: task.capabilities,
    category: task.category,
    context: task.context,
    duration: task.duration,
    independentAuthorship: task.independentAuthorship,
    network: task.network,
    repositoryRules: task.repositoryRules,
    reversibility: task.reversibility,
    taskClass: task.taskClass,
  })
  const choiceQ = req.questions[ROUTING_QUESTION_KEY]
  assert.equal(choiceQ.type, 'choice')
  assert.ok('candidate_0' in choiceQ.criteria)
  assert.ok('candidate_1' in choiceQ.criteria)
})

test('requestRoutingJudgment maps probabilities, receipt, and signal options', async () => {
  const controller = new AbortController()
  let receivedSignal: AbortSignal | undefined
  const evaluator: RoutingJudgmentEvaluator = async (_req, options) => {
    receivedSignal = options?.signal
    return {
      ok: true,
      answers: {
        [ROUTING_QUESTION_KEY]: {
          type: 'choice',
          choice: 'candidate_0',
          confidence: 0.88,
          probabilities: {
            candidate_0: 0.75,
            candidate_1: 0.2,
            unmapped_label: 0.05,
          },
        },
      },
      receipt: {
        costStatus: 'unavailable',
        model: 'judge-model',
        providerRequestId: 'req-42',
        usage: { inputTokens: 120, outputTokens: 15 },
        usageStatus: 'provider-reported',
      },
    }
  }

  const judgment = await requestRoutingJudgment(
    evaluator,
    sampleTask(),
    sampleCandidates(),
    { signal: controller.signal },
  )
  assert.equal(receivedSignal, controller.signal)
  assert.equal(judgment.confidence, 0.88)
  assert.equal(judgment.requestId, 'req-42')
  assert.deepEqual(judgment.model, { provider: 'typesafe', id: 'judge-model' })
  assert.equal(judgment.durationMs, 0)
  assert.equal(judgment.inputTokens, 120)
  assert.equal(judgment.outputTokens, 15)
  assert.equal(judgment.costStatus, 'unavailable')
  assert.deepEqual(
    judgment.choices.map(choice => ({
      id: choice.id,
      probability: choice.probability,
    })),
    [
      { id: 'opencode:m1', probability: 0.75 },
      { id: 'codex:m2', probability: 0.2 },
      { id: 'unmapped_label', probability: 0.05 },
    ],
  )
})

test('requestRoutingJudgment works without options and rejects on evaluator errors or missing answer', async () => {
  const unavailableEvaluator: RoutingJudgmentEvaluator = async () => ({
    ok: false,
    code: 'timed_out',
    status: 'unavailable',
  })
  await assert.rejects(
    requestRoutingJudgment(
      unavailableEvaluator,
      sampleTask(),
      sampleCandidates(),
    ),
    { message: 'timed_out' },
  )

  const missingAnswerEvaluator: RoutingJudgmentEvaluator = async () => ({
    ok: true,
    answers: {} as never,
    receipt: {
      costStatus: 'unavailable',
      model: 'judge-model',
      usage: { inputTokens: 10, outputTokens: 2 },
      usageStatus: 'reconciled',
    },
  })
  await assert.rejects(
    requestRoutingJudgment(
      missingAnswerEvaluator,
      sampleTask(),
      sampleCandidates(),
    ),
    { message: 'Routing judgment omitted its required answer.' },
  )
})
