import {
  parseProseDocument,
  PROSE_PARSER_VERSION,
} from '../parser/document.mts'
import { evaluateDeterministicProse } from '../evaluators/deterministic.mts'
import {
  VOWEN_WRITING_POLICY,
  VOWEN_WRITING_POLICY_VERSION,
} from '../policy/util.mts'
import {
  createProseReceipt,
  serializeProseReceipt,
} from '../receipt/contract.mts'
import { serializeProseJson } from './json.mts'

import type { AgentReplyProfile } from '../profiles.mts'
import type { PolicySurface } from '../policy/types.mts'
import type { ProseRuleResult } from '../receipt/contract.mts'
import type { AgentReplyEvaluationOptions } from '../reply/evaluate.mts'

export const PROSE_CHECKER_VERSION = '1.0.0'

export interface ProseReplyCheckInput {
  readonly content: string
  readonly destination?: string | undefined
  readonly options?: AgentReplyEvaluationOptions | undefined
  readonly profile: AgentReplyProfile
  readonly repositoryRevision?: string | undefined
}

export interface ProseReplyCheckResult {
  readonly exitCode: 0 | 1
  readonly serializedReceipt: string
}

function replySurface(config: {
  readonly detailedAnswerRequested: boolean
  readonly profile: AgentReplyProfile
}): PolicySurface {
  const { detailedAnswerRequested, profile } = config
  if (detailedAnswerRequested) {
    return 'detailed-answer'
  }
  if (profile === 'progress') {
    return 'agent-progress'
  }
  if (profile === 'status') {
    return 'agent-status'
  }
  return 'agent-final'
}

function replyRuleResults(
  input: ProseReplyCheckInput,
  parserStatus: ReturnType<typeof parseProseDocument>['status'],
): ProseRuleResult[] {
  const options = { __proto__: null, ...input.options }
  const surface = replySurface({
    detailedAnswerRequested: options.detailedAnswerRequested === true,
    profile: input.profile,
  })
  const applicableRules = VOWEN_WRITING_POLICY.rules.filter(rule =>
    rule.surfaces.includes(surface),
  )
  const evaluation = evaluateDeterministicProse(input.content, {
    profile: input.profile,
    reply: options,
    ruleIds: applicableRules.map(rule => rule.id),
  })

  return evaluation.results.map(result => {
    const finding =
      parserStatus === 'not-checked'
        ? 'Unsupported syntax prevents a complete deterministic check.'
        : result.findings.length > 0
          ? result.findings.map(item => item.detail).join(' ')
          : result.coverage === 'partial'
            ? 'The active detector covers part of this rule; the full rule remains not-checked.'
            : 'This policy rule has no active evaluator in this checker version.'
    return {
      __proto__: null,
      evaluator: 'deterministic',
      finding,
      ruleId: result.ruleId,
      status: parserStatus === 'not-checked' ? 'not-checked' : result.status,
    }
  })
}

export function evaluateProseReply(
  input: ProseReplyCheckInput,
): ProseReplyCheckResult {
  const options = { __proto__: null, ...input.options }
  const parsed = parseProseDocument(input.content)
  const results = replyRuleResults(input, parsed.status)
  const unsupportedCodes = new Set(
    parsed.unsupportedSyntax.map(syntax => syntax.code),
  )
  const limitations = [
    {
      code: 'partial-policy-implementation',
      detail:
        'This checker evaluates the active agent-reply rules and reports remaining applicable rules as not-checked.',
    },
    ...[...unsupportedCodes].map(code => ({
      __proto__: null,
      code: `parser-${code}`,
      detail: `The parser found unsupported ${code} syntax.`,
    })),
  ]
  const configuration = serializeProseJson({
    destination: input.destination ?? 'agent-reply',
    options,
    profile: input.profile,
    repositoryRevision: input.repositoryRevision,
  })
  const policy = serializeProseJson(VOWEN_WRITING_POLICY)
  const receipt = createProseReceipt({
    configuration,
    content: input.content,
    fullComplianceAssessed: false,
    limitations,
    policy,
    results,
    scope: {
      adapter: 'prose-cli',
      boundary: 'pre-emission',
      destination: input.destination ?? 'agent-reply',
      profile: input.profile,
      repositoryRevision: input.repositoryRevision,
      subject: 'content',
    },
    versions: {
      checker: PROSE_CHECKER_VERSION,
      parser: PROSE_PARSER_VERSION,
      policy: VOWEN_WRITING_POLICY_VERSION,
    },
  })

  return Object.freeze({
    exitCode: receipt.stageStatus === 'fail' ? 1 : 0,
    serializedReceipt: serializeProseReceipt(receipt),
  })
}
