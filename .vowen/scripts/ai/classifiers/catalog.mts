import { buildReviewRequest } from '../review/jev/request.mts'
import { JEV_REVIEW_CATALOG_VERSION } from '../review/jev/catalog.mts'
import { JEV_REVIEW_POLICY } from '../review/jev/policy.mts'
import { JUDGMENT_MODEL } from '../typed-judgment/policy.mts'
import { snapshotJudgmentQuestions } from '../typed-judgment/validation.mts'
import { EVENT_COMMAND_POLICY } from '../balancer/events/cli.mts'
import {
  EVENT_JUDGMENT_REVISION,
  EVENT_QUESTION_KEY,
  eventJudgmentRequest,
} from '../balancer/events/request.mts'
import { EVENT_JUDGMENT_ACTIONS } from '../balancer/events/policy.mts'
import { JEV_COMPACTION_RETAIN_PROBABILITY } from '../balancer/jev/constants.mts'
import { jevQuestions } from '../balancer/jev/protocol.mts'
import { ROUTING_DECISION_POLICY } from '../balancer/routing/cli.mts'
import {
  ROUTING_HARNESSES,
  ROUTING_MODELS,
} from '../balancer/routing/catalog.mts'
import { ROUTING_PROFILE_VERSION } from '../balancer/routing/types.mts'
import {
  ROUTING_QUESTION_KEY,
  routingJudgmentRequest,
} from '../balancer/routing/request.mts'
import { browserJevJudgmentRequest } from '../browser/agent/jev/questions.mts'
import { browserJevActionSpace } from '../browser/agent/jev/action-space.mts'
import {
  BROWSER_JEV_POLICY_VERSION,
  DEFAULT_BROWSER_JEV_POLICY,
} from '../browser/agent/jev/policy.mts'
import { COMMENT_REVIEW_POLICY } from '../../comment-review/policy.mts'
import {
  COMMENT_REVIEW_REVISION,
  commentQuestions,
} from '../../comment-review/questions.mts'
import { TONE_CATALOG_VERSION } from '../../prose/tone/catalog.mts'
import { TONE_REMINDER_CONFIDENCE } from '../../prose/tone/policy.mts'
import { buildToneRequest } from '../../prose/tone/request.mts'
import type {
  ClassifierQuestionDefinition,
  ClassifierRegistryEntry,
} from './types.mts'
import type { CommentUnit } from '../../comment-review/types.mts'
import type { IndexedToolCall } from '../balancer/jev/types.mts'
import type {
  JudgmentQuestion,
  JudgmentQuestions,
} from '../typed-judgment/types.mts'
import type {
  RoutingCandidate,
  TaskDescriptor,
} from '../balancer/routing/types.mts'
import type { BrowserJevObservation } from '../browser/agent/jev/types.mts'

type QuestionMap = ReadonlyMap<string, JudgmentQuestion>

function snapshotQuestionMap(value: unknown): QuestionMap {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(
      'Classifier snapshot rejected. Where: consumer questions. Saw: a non-object question map. Wanted: typed judgment questions. Fix: correct the consumer builder.',
    )
  }
  const count = Object.keys(value).length
  const snapshot = snapshotJudgmentQuestions(value as JudgmentQuestions, count)
  return new Map(Object.entries(snapshot))
}

function questionMap(value: unknown): QuestionMap {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(
      'Classifier snapshot rejected. Where: consumer request. Saw: a non-object request. Wanted: one typed judgment request. Fix: correct the consumer builder.',
    )
  }
  return snapshotQuestionMap((value as Record<string, unknown>)['questions'])
}

export function classifierQuestionSnapshot(
  id: string,
  question: JudgmentQuestion,
): ClassifierQuestionDefinition {
  const base = {
    id,
    instructions: question.instructions,
    statePaths: question.statePaths,
  }
  if (question.type === 'choice') {
    return {
      ...base,
      answerSpace: { criteria: question.criteria, kind: 'choice' },
    }
  }
  if (question.type === 'noul') {
    return {
      ...base,
      answerSpace: {
        ...(question.criteria === undefined
          ? {}
          : { criteria: question.criteria }),
        kind: 'noul',
      },
    }
  }
  return {
    ...base,
    answerSpace: { kind: 'score', levels: question.levels },
  }
}

export function generatedClassifierQuestionSnapshot(
  id: string,
  question: JudgmentQuestion,
  contractVersion: string,
): ClassifierQuestionDefinition {
  const fixed = classifierQuestionSnapshot(id, question)
  if (question.type === 'choice') {
    return {
      ...fixed,
      answerSpace: {
        contractVersion,
        criteria: question.criteria,
        kind: 'generated',
        primitive: 'choice',
      },
    }
  }
  if (question.type === 'noul') {
    return {
      ...fixed,
      answerSpace: {
        contractVersion,
        ...(question.criteria === undefined
          ? {}
          : { criteria: question.criteria }),
        kind: 'generated',
        primitive: 'noul',
      },
    }
  }
  return {
    ...fixed,
    answerSpace: {
      contractVersion,
      kind: 'generated',
      levels: question.levels,
      primitive: 'score',
    },
  }
}

function compactionQuestions(): readonly ClassifierQuestionDefinition[] {
  const calls: IndexedToolCall[] = [
    {
      call: {
        callIndex: 0,
        id: 'registry-call',
        localId: 'candidate',
        name: 'Read',
        pinned: false,
        result: {},
        resultIndex: 1,
        resultText: 'registry fixture',
      },
      index: 0,
    },
  ]
  const questions = snapshotQuestionMap(jevQuestions(calls))
  return [
    generatedClassifierQuestionSnapshot(
      'tool_call_relevance',
      questions.get('candidate_call')!,
      'compaction-candidate-v1',
    ),
    generatedClassifierQuestionSnapshot(
      'tool_result_relevance',
      questions.get('candidate_result')!,
      'compaction-candidate-v1',
    ),
  ]
}

function reviewQuestions(): readonly ClassifierQuestionDefinition[] {
  const request = buildReviewRequest({
    description: 'Bounded registry fixture.',
    slices: [],
  })
  return [...questionMap(request)].map(([id, question]) =>
    classifierQuestionSnapshot(id, question),
  )
}

function commentQuestion(
  id: 'accuracy' | 'usefulness',
): ClassifierQuestionDefinition {
  const unit: CommentUnit = {
    attachment: 'statement',
    column: 1,
    endColumn: 2,
    endLine: 1,
    endOffset: 1,
    extraction: 'ast',
    kind: 'line',
    language: 'typescript',
    line: 1,
    offset: 0,
    path: 'fixture.mts',
    protected: false,
    snapshotHash: 'registry-fixture',
    text: 'registry fixture',
  }
  return classifierQuestionSnapshot(
    id,
    questionMap(commentQuestions(unit, [])).get(id)!,
  )
}

function toneQuestions(): readonly ClassifierQuestionDefinition[] {
  return [
    ...questionMap(
      buildToneRequest('Registry fixture.', 'documentation', 'manual'),
    ),
  ].map(([id, question]) => classifierQuestionSnapshot(id, question))
}

function routingQuestions(): readonly ClassifierQuestionDefinition[] {
  const task: TaskDescriptor = {
    access: 'read',
    blastRadius: 'local',
    breadth: 'one-file',
    capabilities: ['read'],
    category: 'registry-snapshot',
    context: 'small',
    duration: 'short',
    independentAuthorship: false,
    network: 'forbidden',
    repositoryRules: true,
    reversibility: 'reversible',
    taskClass: 'mechanical',
  }
  const candidates: RoutingCandidate[] = ROUTING_MODELS.slice(0, 2).map(
    (model, index) => {
      const harness = ROUTING_HARNESSES.find(
        entry => entry.id === model.allowedHarnesses[0],
      )
      if (harness === undefined) {
        throw new TypeError('Routing snapshot has no registered harness.')
      }
      return {
        __proto__: null,
        harness,
        id: `snapshot-candidate-${String(index)}`,
        model,
      }
    },
  )
  const request = routingJudgmentRequest(task, candidates)
  return [
    generatedClassifierQuestionSnapshot(
      ROUTING_QUESTION_KEY,
      questionMap(request).get(ROUTING_QUESTION_KEY)!,
      'eligible-candidates-v1',
    ),
  ]
}

function eventQuestions(): readonly ClassifierQuestionDefinition[] {
  const request = eventJudgmentRequest(EVENT_JUDGMENT_ACTIONS, {
    source: 'registry-snapshot',
  })
  return [
    generatedClassifierQuestionSnapshot(
      EVENT_QUESTION_KEY,
      questionMap(request).get(EVENT_QUESTION_KEY)!,
      'allowed-event-actions-v1',
    ),
  ]
}

function browserQuestions(): readonly ClassifierQuestionDefinition[] {
  const observation: BrowserJevObservation = {
    activeTaskTab: true,
    capabilities: {
      frames: false,
      keyboardWidgets: true,
      nestedScrolling: false,
      popups: false,
      shadowRoots: false,
      uploads: false,
    },
    capturedAtMs: 1,
    documentId: 'registry-document',
    durationMs: 1,
    excludedNodes: 0,
    freshnessToken: 'registry-freshness',
    nodes: ['primary', 'secondary'].map((name, index) => ({
      __proto__: null,
      enabled: true,
      frameId: 'registry-frame',
      geometry: { height: 20, width: 80, x: 0, y: index * 20 },
      id: `snapshot-target-${name}`,
      name,
      occluded: false,
      options: [],
      role: 'button',
      scrollable: false,
    })),
    sessionId: 'registry-session',
    sessionRevision: 1,
    surface: 'page',
    unsupported: [],
  }
  const request = browserJevJudgmentRequest(
    'Choose a representative action.',
    observation,
    browserJevActionSpace(observation),
  )
  return [...questionMap(request)].map(([id, question]) =>
    generatedClassifierQuestionSnapshot(
      id.startsWith('target_') ? 'target_<operation>' : id,
      question,
      'browser-observation-actions-v1',
    ),
  )
}

function registryEntry(
  input: Omit<ClassifierRegistryEntry, 'approvedModels' | 'labeledCorpus'>,
): ClassifierRegistryEntry {
  return Object.freeze({
    ...input,
    approvedModels: Object.freeze([JUDGMENT_MODEL]),
    labeledCorpus: Object.freeze({
      developmentFamily: `${input.id}-development-v1`,
      holdoutFamily: `${input.id}-holdout-v1`,
    }),
  })
}

export const CLASSIFIER_REGISTRY: readonly ClassifierRegistryEntry[] =
  Object.freeze([
    registryEntry({
      answerSpaceVersion: '1',
      consumers: ['ai-balancer compaction'],
      fallback: 'preserve the original conversation object',
      id: 'compaction',
      owner: 'ai-balancer',
      questionRevision: 'compaction-v1',
      questions: compactionQuestions(),
      requestProfileVersion: 'compaction-v1',
      rolloutMode: 'off',
      thresholds: [
        {
          name: 'retain-probability',
          value: JEV_COMPACTION_RETAIN_PROBABILITY,
        },
      ],
    }),
    registryEntry({
      answerSpaceVersion: '1',
      consumers: ['ai-balancer model picker'],
      fallback: 'use the deterministic current-session picker',
      id: 'model-routing',
      owner: 'ai-balancer',
      questionRevision: ROUTING_PROFILE_VERSION,
      questions: routingQuestions(),
      requestProfileVersion: 'routing-v1',
      rolloutMode: 'off',
      thresholds: [
        {
          name: 'confidence',
          value: ROUTING_DECISION_POLICY.confidenceThreshold,
        },
        {
          name: 'top-two-margin',
          value: ROUTING_DECISION_POLICY.marginThreshold,
        },
      ],
    }),
    registryEntry({
      answerSpaceVersion: '1',
      consumers: ['event orchestrator'],
      fallback: 'wake the orchestrator',
      id: 'event-routing',
      owner: 'ai-balancer',
      questionRevision: EVENT_JUDGMENT_REVISION,
      questions: eventQuestions(),
      requestProfileVersion: 'routing-v1',
      rolloutMode: 'shadow',
      thresholds: [
        {
          name: 'confidence',
          value: EVENT_COMMAND_POLICY.confidenceThreshold,
        },
        {
          name: 'top-two-margin',
          value: EVENT_COMMAND_POLICY.marginThreshold,
        },
      ],
    }),
    registryEntry({
      answerSpaceVersion: '1',
      consumers: ['pull-request review report'],
      fallback: 'retain deterministic review findings and require human review',
      id: 'pr-review',
      owner: 'review',
      questionRevision: JEV_REVIEW_CATALOG_VERSION,
      questions: reviewQuestions(),
      requestProfileVersion: 'explicit-v1',
      rolloutMode: 'report-only',
      thresholds: [
        { name: 'review-lead', value: JEV_REVIEW_POLICY.lead },
        {
          name: 'critical-corroborated',
          value: JEV_REVIEW_POLICY.critical,
        },
      ],
    }),
    registryEntry({
      answerSpaceVersion: '1',
      consumers: ['manual comment review'],
      fallback: 'leave the comment unchanged',
      id: 'comment-accuracy',
      owner: 'comment-review',
      questionRevision: COMMENT_REVIEW_REVISION,
      questions: [commentQuestion('accuracy')],
      requestProfileVersion: 'explicit-v1',
      rolloutMode: 'manual',
      thresholds: [
        { name: 'contradiction', value: COMMENT_REVIEW_POLICY.contradiction },
        { name: 'context', value: COMMENT_REVIEW_POLICY.context },
      ],
    }),
    registryEntry({
      answerSpaceVersion: '1',
      consumers: ['manual comment review'],
      fallback: 'leave the comment unchanged',
      id: 'comment-usefulness',
      owner: 'comment-review',
      questionRevision: COMMENT_REVIEW_REVISION,
      questions: [commentQuestion('usefulness')],
      requestProfileVersion: 'explicit-v1',
      rolloutMode: 'manual',
      thresholds: [
        {
          name: 'low-priority-redundancy',
          value: COMMENT_REVIEW_POLICY.redundancy,
        },
      ],
    }),
    registryEntry({
      answerSpaceVersion: '1',
      consumers: ['manual prose tone review'],
      fallback: 'emit no semantic tone reminder',
      id: 'tone',
      owner: 'prose',
      questionRevision: TONE_CATALOG_VERSION,
      questions: toneQuestions(),
      requestProfileVersion: 'explicit-v1',
      rolloutMode: 'manual',
      thresholds: [
        { name: 'reminder-confidence', value: TONE_REMINDER_CONFIDENCE },
      ],
    }),
    registryEntry({
      answerSpaceVersion: '1',
      consumers: ['manual browser action advice'],
      fallback: 'perform no browser action',
      id: 'browser-advice',
      owner: 'browser',
      questionRevision: BROWSER_JEV_POLICY_VERSION,
      questions: browserQuestions(),
      requestProfileVersion: 'explicit-v1',
      rolloutMode: 'off',
      thresholds: [
        {
          name: 'confidence',
          value: DEFAULT_BROWSER_JEV_POLICY.confidenceThreshold,
        },
        {
          name: 'top-two-margin',
          value: DEFAULT_BROWSER_JEV_POLICY.marginThreshold,
        },
      ],
    }),
  ])

export const CLASSIFIERS_BY_ID: ReadonlyMap<string, ClassifierRegistryEntry> =
  new Map(CLASSIFIER_REGISTRY.map(entry => [entry.id, entry]))
