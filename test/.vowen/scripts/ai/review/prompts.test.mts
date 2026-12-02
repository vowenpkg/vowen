import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { ReviewFinding } from '../../../../../.vowen/scripts/ai/review/findings.mts'
import {
  buildFinderPrompt,
  buildRebuttalPrompt,
  buildVerifierPrompt,
  type ReviewPromptScope,
} from '../../../../../.vowen/scripts/ai/review/prompts.mts'

const BASE_SCOPE: ReviewPromptScope = {
  baseSha: '1111111111111111111111111111111111111111',
  description: 'Fix edge case in parser',
  headSha: '2222222222222222222222222222222222222222',
  mergeBase: '3333333333333333333333333333333333333333',
  pullRequest: 'https://github.com/org/repo/pull/42',
  repository: 'org/repo',
  slices: [{ path: 'src/parser.ts', text: '+return value ?? ""' }],
  sourceContext: [
    { path: 'src/parser.ts', text: 'export function parse() {}' },
  ],
}

const SAMPLE_FINDINGS: readonly ReviewFinding[] = [
  {
    claim: 'Null dereference',
    evidence: '+return value.trim()',
    file: 'src/parser.ts',
    id: 'finding-1',
    impact: 'Throws TypeError',
    line: 10,
    reachableFailurePath: 'parse -> trim',
    relatedLocations: [],
    reviewers: ['finder'],
    rootCause: 'Missing null guard',
    severity: 'high',
    status: 'unresolved',
    suggestedFix: 'Guard null',
    suggestion: 'return (value ?? "").trim()',
    trigger: 'Empty input',
    verifierReason: 'Insufficient context',
  },
]

describe('ai/review/prompts', () => {
  it('builds finder prompts with explicit scope/focus and fallback defaults', () => {
    const explicit = buildFinderPrompt(BASE_SCOPE, 'security risk')
    assert.match(explicit, /Repository: org\/repo/)
    assert.match(
      explicit,
      /Pull request: https:\/\/github\.com\/org\/repo\/pull\/42/,
    )
    assert.match(explicit, /Review focus: security risk/)
    assert.match(explicit, /Requirements and symptom: Fix edge case in parser/)
    assert.ok(explicit.includes(JSON.stringify(BASE_SCOPE.slices)))
    assert.ok(explicit.includes(JSON.stringify(BASE_SCOPE.sourceContext)))

    const fallback = buildFinderPrompt({
      ...BASE_SCOPE,
      pullRequest: undefined,
      repository: '',
    })
    assert.match(fallback, /Repository: local checkout/)
    assert.match(fallback, /Pull request: local branch/)
    assert.match(
      fallback,
      /Review focus: general behavior, data integrity, security, and error handling/,
    )
  })

  it('builds verifier and rebuttal prompts embedding candidates, slices, and source context', () => {
    const verifier = buildVerifierPrompt(BASE_SCOPE, SAMPLE_FINDINGS)
    assert.match(verifier, /Independently verify each candidate finding/)
    assert.match(verifier, /Base SHA: 1111111/)
    assert.match(verifier, /Merge base: 3333333/)
    assert.match(verifier, /Head SHA: 2222222/)
    assert.ok(verifier.includes(JSON.stringify(SAMPLE_FINDINGS)))
    assert.ok(verifier.includes(JSON.stringify(BASE_SCOPE.slices)))
    assert.ok(verifier.includes(JSON.stringify(BASE_SCOPE.sourceContext)))

    const rebuttal = buildRebuttalPrompt(BASE_SCOPE, SAMPLE_FINDINGS)
    assert.match(rebuttal, /Make one bounded rebuttal pass/)
    assert.ok(rebuttal.includes(JSON.stringify(SAMPLE_FINDINGS)))
    assert.ok(rebuttal.includes(JSON.stringify(BASE_SCOPE.slices)))
    assert.ok(rebuttal.includes(JSON.stringify(BASE_SCOPE.sourceContext)))
  })
})
