import { AGENT_REPLY_WORD_LIMITS } from '../profiles.mts'

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

import type { AgentReplyProfile } from '../profiles.mts'
import type { ProseReplyCheckInput } from './evaluate.mts'
import type {
  AgentReplyBudgetException,
  AgentReplyEvaluationOptions,
  AgentReplyProgressEvidence,
  AgentReplyRequiredText,
} from '../reply/evaluate.mts'

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function assertKnownKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  name: string,
): void {
  const extra = Object.keys(value).filter(key => !allowed.has(key))
  if (extra.length > 0) {
    throw new Error(`${name} has unknown key ${extra[0]}`)
  }
}

function optionalString(value: unknown, name: string): string | undefined {
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== 'string') {
    throw new Error(`${name} must be a string`)
  }
  return value
}

function optionalBoolean(value: unknown, name: string): boolean | undefined {
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== 'boolean') {
    throw new Error(`${name} must be a boolean`)
  }
  return value
}

function parseBudgetException(
  value: unknown,
): AgentReplyBudgetException | undefined {
  if (value === undefined) {
    return undefined
  }
  if (!isPlainObject(value)) {
    throw new Error('options.budgetException must be an object')
  }
  assertKnownKeys(
    value,
    new Set(['detail', 'reason']),
    'options.budgetException',
  )
  if (
    !isNonEmptyString(value['detail']) ||
    value['reason'] !== 'material-facts'
  ) {
    throw new Error(
      'options.budgetException requires string detail and reason material-facts',
    )
  }
  return { detail: value['detail'], reason: value['reason'] }
}

function parseProgressEvidence(
  value: unknown,
): AgentReplyProgressEvidence | undefined {
  if (value === undefined) {
    return undefined
  }
  if (!isPlainObject(value)) {
    throw new Error('options.progressEvidence must be an object')
  }
  assertKnownKeys(value, new Set(['kind', 'text']), 'options.progressEvidence')
  const kinds = new Set(['blocker', 'decision', 'elapsed-wait', 'result'])
  if (!kinds.has(String(value['kind'])) || typeof value['text'] !== 'string') {
    throw new Error(
      'options.progressEvidence requires a registered kind and string text',
    )
  }
  return value as unknown as AgentReplyProgressEvidence
}

function parseRequiredText(
  value: unknown,
): readonly AgentReplyRequiredText[] | undefined {
  if (value === undefined) {
    return undefined
  }
  if (!Array.isArray(value)) {
    throw new Error('options.requiredText must be an array')
  }
  const kinds = new Set(['exact-identifier', 'material-fact', 'qualification'])
  return value.map((item, index) => {
    if (!isPlainObject(item)) {
      throw new Error(`options.requiredText[${index}] must be an object`)
    }
    assertKnownKeys(
      item,
      new Set(['kind', 'value']),
      `options.requiredText[${index}]`,
    )
    if (!kinds.has(String(item['kind'])) || !isNonEmptyString(item['value'])) {
      throw new Error(
        `options.requiredText[${index}] requires a registered kind and string value`,
      )
    }
    return item as unknown as AgentReplyRequiredText
  })
}

function parseOptions(value: unknown): AgentReplyEvaluationOptions | undefined {
  if (value === undefined) {
    return undefined
  }
  if (!isPlainObject(value)) {
    throw new Error('options must be an object')
  }
  assertKnownKeys(
    value,
    new Set([
      'budgetException',
      'detailedAnswerRequested',
      'newStatusRequest',
      'previousReply',
      'progressEvidence',
      'requiredText',
    ]),
    'options',
  )
  return {
    budgetException: parseBudgetException(value['budgetException']),
    detailedAnswerRequested: optionalBoolean(
      value['detailedAnswerRequested'],
      'options.detailedAnswerRequested',
    ),
    newStatusRequest: optionalBoolean(
      value['newStatusRequest'],
      'options.newStatusRequest',
    ),
    previousReply: optionalString(
      value['previousReply'],
      'options.previousReply',
    ),
    progressEvidence: parseProgressEvidence(value['progressEvidence']),
    requiredText: parseRequiredText(value['requiredText']),
  }
}

function isAgentReplyProfile(value: string): value is AgentReplyProfile {
  return Object.hasOwn(AGENT_REPLY_WORD_LIMITS, value)
}

export function parseProseReplyEnvelope(input: string): ProseReplyCheckInput {
  const value: unknown = JSON.parse(input)
  if (!isPlainObject(value)) {
    throw new Error('the JSON envelope must be an object')
  }
  assertKnownKeys(
    value,
    new Set([
      'content',
      'destination',
      'options',
      'profile',
      'repositoryRevision',
    ]),
    'the JSON envelope',
  )
  if (
    typeof value['content'] !== 'string' ||
    typeof value['profile'] !== 'string' ||
    !isAgentReplyProfile(value['profile'])
  ) {
    throw new Error(
      'the JSON envelope requires string content and a valid profile',
    )
  }
  return {
    content: value['content'],
    destination: optionalString(value['destination'], 'destination'),
    options: parseOptions(value['options']),
    profile: value['profile'],
    repositoryRevision: optionalString(
      value['repositoryRevision'],
      'repositoryRevision',
    ),
  }
}
