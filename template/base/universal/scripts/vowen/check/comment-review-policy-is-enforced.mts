#!/usr/bin/env node
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'

import { commentCandidateToFinding } from '../scanning-quality/comment-findings.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { CommentCandidate } from '../comment-review/types.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getDefaultLogger()

export function commentReviewPolicyFindings(): string[] {
  const unit = {
    attachment: 'uncertain',
    column: 1,
    endColumn: 4,
    endLine: 1,
    endOffset: 3,
    extraction: 'fallback',
    kind: 'line',
    language: 'typescript',
    line: 1,
    offset: 0,
    path: 'fixture.ts',
    protected: false,
    snapshotHash: 'fixture',
    text: 'claim',
  } as const
  const base = {
    accuracy: 'contradicted',
    contradictionProbability: 0.99,
    evidence: ['L1'],
    sufficientContextProbability: 0.99,
    unit,
    usefulness: 'adds-context',
    usefulnessProbability: 0.99,
  } as const
  const unverified = { ...base, verified: false } satisfies CommentCandidate
  const redundancy = {
    ...base,
    accuracy: 'supported',
    usefulness: 'restates-code',
    verified: true,
  } satisfies CommentCandidate
  const findings: string[] = []
  if (commentCandidateToFinding(unverified) !== undefined) {
    findings.push('unverified comment candidates can become quality findings')
  }
  if (commentCandidateToFinding(redundancy) !== undefined) {
    findings.push('comment redundancy can become a quality finding')
  }
  return findings
}

export function main(): number {
  const findings = commentReviewPolicyFindings()
  for (const finding of findings) {
    logger.error(finding)
  }
  return findings.length === 0 ? 0 : 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks comment review cannot grade unverified or redundant candidates',
  help: 'Usage: node scripts/vowen/check/comment-review-policy-is-enforced.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
