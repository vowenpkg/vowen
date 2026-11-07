#!/usr/bin/env node
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'

import { JEV_REVIEW_CHECKS } from '../ai/review/jev/catalog.mts'
import { decideReview } from '../ai/review/jev/policy.mts'
import { reviewQuestionKey } from '../ai/review/jev/request.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ChoiceAnswer } from '../ai/typed-judgment/types.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getDefaultLogger()

export function jevReviewPolicyFindings(): string[] {
  const no: ChoiceAnswer = {
    choice: 'no',
    confidence: 1,
    probabilities: { insufficient_context: 0, no: 1, yes: 0 },
    type: 'choice',
  }
  const answers = Object.fromEntries(
    JEV_REVIEW_CHECKS.map(check => [
      reviewQuestionKey(check.key),
      check.key === 'hardcoded-credential'
        ? {
            choice: 'yes',
            confidence: 0.96,
            probabilities: {
              insufficient_context: 0.01,
              no: 0.03,
              yes: 0.96,
            },
            type: 'choice' as const,
          }
        : no,
    ]),
  )
  const findings: string[] = []
  if (decideReview(answers, {}).verdict === 'block') {
    findings.push('an uncorroborated critical result can block')
  }
  if (decideReview(answers, { 'secret-scan': true }).verdict !== 'block') {
    findings.push('a corroborated critical result does not block')
  }
  return findings
}

export function main(): number {
  const findings = jevReviewPolicyFindings()
  for (const finding of findings) {
    logger.error(finding)
  }
  return findings.length === 0 ? 0 : 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks JEV review verdicts require deterministic critical corroboration',
  help: 'Usage: node scripts/vowen/check/jev-review-policy-is-enforced.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
