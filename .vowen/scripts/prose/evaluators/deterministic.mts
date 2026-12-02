import { Buffer } from 'node:buffer'

import { scanEmDashes } from '../em-dash.mts'
import { parseProseDocument } from '../parser/document.mts'
import { writingPolicyRuleById } from '../policy/util.mts'
import { evaluateAgentReply } from '../reply/evaluate.mts'
import { countProseWords } from '../util.mts'

import type { ProseByteRange } from '../parser/document.mts'
import type { AgentReplyProfile } from '../profiles.mts'
import type { ProseResultStatus } from '../receipt/contract.mts'
import type { AgentReplyEvaluationOptions } from '../reply/evaluate.mts'

export interface DeterministicProseFinding extends ProseByteRange {
  readonly detail: string
  readonly location: 'document' | 'exact'
  readonly ruleId: string
  readonly status: 'fail' | 'review-required'
}

export interface DeterministicProseResult {
  readonly coverage: 'partial' | 'none'
  readonly findings: readonly DeterministicProseFinding[]
  readonly ruleId: string
  readonly status: ProseResultStatus
}

export interface DeterministicProseConfig {
  readonly profile?: AgentReplyProfile | undefined
  readonly reply?: AgentReplyEvaluationOptions | undefined
  readonly ruleIds: readonly string[]
}

export interface DeterministicProseEvaluation {
  readonly results: readonly DeterministicProseResult[]
  readonly words: number
}

export function evaluateDeterministicProse(
  source: string,
  config: DeterministicProseConfig,
): DeterministicProseEvaluation {
  const options = { __proto__: null, ...config }
  const parsed = parseProseDocument(source)
  const findings: DeterministicProseFinding[] = []
  const checked = new Set<string>()
  if (options.ruleIds.includes('ST-08') && parsed.status === 'pass') {
    checked.add('ST-08')
    const lines = source.split(/(?<=\n)/u)
    for (const finding of scanEmDashes(source)) {
      const prefix = lines.slice(0, finding.line - 1).join('')
      const startByte =
        Buffer.byteLength(prefix) +
        Buffer.byteLength(finding.text.slice(0, finding.column - 1))
      const endByte = startByte + Buffer.byteLength('—')
      if (
        parsed.spans.some(
          span => span.startByte < endByte && span.endByte > startByte,
        )
      ) {
        continue
      }
      findings.push({
        detail: 'Replace the authored em dash with a plain hyphen.',
        endByte,
        location: 'exact',
        ruleId: 'ST-08',
        startByte,
        status: 'fail',
      })
    }
  }
  if (options.profile !== undefined) {
    const reply = evaluateAgentReply(source, options.profile, options.reply)
    checked.add('AG-02')
    if (options.profile === 'progress') {
      checked.add('AG-04')
    }
    if (options.reply?.previousReply !== undefined) {
      checked.add('AG-05')
    }
    if (options.reply?.requiredText?.length) {
      checked.add('AG-11')
    }
    for (const finding of reply.findings) {
      findings.push({
        detail: finding.detail,
        endByte: Buffer.byteLength(source),
        location: 'document',
        ruleId: finding.id,
        startByte: 0,
        status: finding.status,
      })
    }
  }
  const results = [...new Set(options.ruleIds)].map(ruleId => {
    const matches = findings.filter(finding => finding.ruleId === ruleId)
    const supported =
      writingPolicyRuleById(ruleId) !== undefined && checked.has(ruleId)
    return {
      __proto__: null,
      coverage: supported ? ('partial' as const) : ('none' as const),
      findings: matches,
      ruleId,
      status: matches.some(finding => finding.status === 'fail')
        ? ('fail' as const)
        : matches.length > 0
          ? ('review-required' as const)
          : ('not-checked' as const),
    }
  })
  const evaluation = {
    __proto__: null,
    results,
    words: countProseWords(source),
  }
  return evaluation
}
