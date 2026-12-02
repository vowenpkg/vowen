import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  applyFindingSuggestions,
  applyFindingVerifications,
  attachRebuttalNotes,
  candidateRows,
  capitalize,
  findingId,
  mergeFindingCandidates,
  normalizeRootCause,
  parseCandidate,
  parseFindingCandidates,
  parseFindingVerifications,
  renderFindingReport,
  severityRank,
  validateFindingSuggestions,
} from '../../../../../.vowen/scripts/ai/review/findings.mts'
import type {
  FindingCandidate,
  ReviewFinding,
} from '../../../../../.vowen/scripts/ai/review/findings.mts'

function makeCandidate(
  overrides: Partial<FindingCandidate> = {},
): FindingCandidate {
  return {
    rootCause: 'Missing null guard in parser',
    file: 'src/parser.ts',
    line: 42,
    severity: 'high',
    claim: 'Null input throws unhandled TypeError',
    trigger: 'When input is null',
    reachableFailurePath: 'parse() -> readField()',
    impact: 'Crashes request handler',
    evidence: 'Line 42 dereferences input.value directly',
    suggestedFix: undefined,
    suggestion: undefined,
    ...overrides,
  }
}

function makeFinding(overrides: Partial<ReviewFinding> = {}): ReviewFinding {
  const candidate = makeCandidate(overrides)
  return {
    ...candidate,
    id: overrides.id ?? findingId(candidate),
    reviewers: overrides.reviewers ?? ['reviewer-a'],
    relatedLocations: overrides.relatedLocations ?? [],
    status: overrides.status ?? 'unverified',
    verifierReason: overrides.verifierReason,
  }
}

describe('parseFindingCandidates', () => {
  it('returns an error when JSON is invalid', () => {
    const result = parseFindingCandidates('{not-json', 'reviewer-a')
    assert.deepEqual(result, {
      findings: [],
      error: 'finder returned invalid JSON',
    })
  })

  it('returns an error when JSON does not contain a findings array', () => {
    const result = parseFindingCandidates('{"other":[]}', 'reviewer-a')
    assert.deepEqual(result, {
      findings: [],
      error: 'finder JSON did not contain a findings array',
    })
  })

  it('returns an error when a candidate fails schema validation', () => {
    const result = parseFindingCandidates(
      JSON.stringify({ findings: [{ severity: 'unknown' }] }),
      'reviewer-a',
    )
    assert.equal(result.findings.length, 0)
    assert.match(
      result.error ?? '',
      /^finder candidate 1 failed schema validation:/,
    )
  })

  it('parses valid candidates from top-level array and object wrapper', () => {
    const candidate = makeCandidate({
      suggestedFix: 'Check for null first',
      suggestion: 'if (!input) return',
    })
    const fromArray = parseFindingCandidates(
      JSON.stringify([candidate]),
      'reviewer-a',
    )
    assert.equal(fromArray.error, undefined)
    assert.equal(fromArray.findings.length, 1)
    assert.deepEqual(fromArray.findings[0], {
      ...candidate,
      id: 'missing null guard in parser',
      reviewers: ['reviewer-a'],
      relatedLocations: [],
      status: 'unverified',
      verifierReason: undefined,
    })

    const fromWrapper = parseFindingCandidates(
      JSON.stringify({ findings: [makeCandidate()] }),
      'reviewer-b',
    )
    assert.equal(fromWrapper.error, undefined)
    assert.equal(fromWrapper.findings.length, 1)
    assert.equal(fromWrapper.findings[0]?.suggestedFix, undefined)
    assert.equal(fromWrapper.findings[0]?.suggestion, undefined)
  })
})

describe('mergeFindingCandidates', () => {
  it('merges duplicate findings, keeping highest severity and deduplicated metadata', () => {
    const first = makeFinding({
      rootCause: 'Missing-Null Guard!',
      file: 'src/a.ts',
      line: 10,
      severity: 'medium',
      evidence: 'Evidence A',
      reviewers: ['reviewer-a'],
    })
    const second = makeFinding({
      rootCause: 'missing null guard',
      file: 'src/b.ts',
      line: 20,
      severity: 'critical',
      evidence: 'Evidence B',
      reviewers: ['reviewer-b', 'reviewer-a'],
      suggestedFix: 'Add null guard',
      suggestion: 'return null',
    })
    const third = makeFinding({
      rootCause: 'missing null guard',
      file: 'src/b.ts',
      line: 20,
      severity: 'low',
      evidence: 'Evidence A\n\nRelated evidence: Evidence B',
      reviewers: ['reviewer-b'],
      suggestedFix: 'Other fix',
      suggestion: 'other suggestion',
    })
    const distinct = makeFinding({
      rootCause: 'Unbounded cache growth',
    })

    const merged = mergeFindingCandidates([first, second, third, distinct])
    assert.equal(merged.length, 2)
    assert.equal(merged[0]?.id, 'missing null guard')
    assert.equal(merged[0]?.severity, 'critical')
    assert.deepEqual(merged[0]?.reviewers, ['reviewer-a', 'reviewer-b'])
    assert.deepEqual(merged[0]?.relatedLocations, ['src/b.ts:20'])
    assert.equal(
      merged[0]?.evidence,
      'Evidence A\n\nRelated evidence: Evidence B',
    )
    assert.equal(merged[0]?.suggestedFix, 'Add null guard')
    assert.equal(merged[0]?.suggestion, 'return null')
    assert.equal(merged[1]?.id, 'unbounded cache growth')
  })
})

describe('parseFindingVerifications', () => {
  it('handles invalid JSON and malformed verification payloads', () => {
    assert.deepEqual(parseFindingVerifications('{bad'), {
      verifications: [],
      error: 'verifier returned invalid JSON',
    })
    assert.deepEqual(parseFindingVerifications('[]'), {
      verifications: [],
      error: 'verifier JSON did not contain a verifications array',
    })
    assert.deepEqual(parseFindingVerifications('{"verifications":{}}'), {
      verifications: [],
      error: 'verifier JSON did not contain a verifications array',
    })
    assert.deepEqual(parseFindingVerifications('{"verifications":[null]}'), {
      verifications: [],
      error: 'verifier returned a malformed finding decision',
    })
    assert.deepEqual(
      parseFindingVerifications(
        JSON.stringify({
          verifications: [{ id: 1, status: 'confirmed', reason: 'ok' }],
        }),
      ),
      {
        verifications: [],
        error: 'verifier returned a finding decision outside the schema',
      },
    )
    assert.deepEqual(
      parseFindingVerifications(
        JSON.stringify({
          verifications: [{ id: 'f1', status: 'bogus', reason: 'ok' }],
        }),
      ),
      {
        verifications: [],
        error: 'verifier returned a finding decision outside the schema',
      },
    )
    assert.deepEqual(
      parseFindingVerifications(
        JSON.stringify({
          verifications: [{ id: 'f1', status: 'confirmed', reason: '   ' }],
        }),
      ),
      {
        verifications: [],
        error: 'verifier returned a finding decision outside the schema',
      },
    )
  })

  it('parses valid verifications', () => {
    const parsed = parseFindingVerifications(
      JSON.stringify({
        verifications: [
          { id: 'f1', status: 'confirmed', reason: 'Reproduced locally' },
          { id: 'f2', status: 'design-decision', reason: 'Intentional' },
        ],
      }),
    )
    assert.equal(parsed.error, undefined)
    assert.deepEqual(parsed.verifications, [
      { id: 'f1', status: 'confirmed', reason: 'Reproduced locally' },
      { id: 'f2', status: 'design-decision', reason: 'Intentional' },
    ])
  })
})

describe('applyFindingVerifications and applyFindingSuggestions', () => {
  it('applies matching verifications and defaults missing ones to unresolved', () => {
    const f1 = makeFinding({ id: 'f1' })
    const f2 = makeFinding({ id: 'f2' })
    const verified = applyFindingVerifications(
      [f1, f2],
      [{ id: 'f1', status: 'refuted', reason: 'Guarded upstream' }],
    )
    assert.equal(verified[0]?.status, 'refuted')
    assert.equal(verified[0]?.verifierReason, 'Guarded upstream')
    assert.equal(verified[1]?.status, 'unresolved')
    assert.equal(
      verified[1]?.verifierReason,
      'No independent verifier result was available.',
    )
  })

  it('applies suggestions only to matching findings', () => {
    const f1 = makeFinding({ id: 'f1' })
    const f2 = makeFinding({ id: 'f2' })
    const updated = applyFindingSuggestions(
      [f1, f2],
      [{ id: 'f1', suggestedFix: 'Use optional chaining', suggestion: 'x?.y' }],
    )
    assert.equal(updated[0]?.suggestedFix, 'Use optional chaining')
    assert.equal(updated[0]?.suggestion, 'x?.y')
    assert.equal(updated[1], f2)
  })
})

describe('renderFindingReport', () => {
  it('renders empty finding report message', () => {
    assert.equal(
      renderFindingReport([]),
      '## Findings\n\nNo actionable findings were returned by the available reviewers.\n',
    )
  })

  it('renders optional and required sections for findings', () => {
    const rich = makeFinding({
      id: 'rich',
      severity: 'critical',
      status: 'confirmed',
      suggestedFix: 'Guard null',
      suggestion: 'if (!x) return',
      verifierReason: 'Confirmed by trace',
      relatedLocations: ['src/other.ts:9'],
    })
    const minimal = makeFinding({
      id: 'minimal',
      severity: 'low',
      status: 'unverified',
      verifierReason: undefined,
      relatedLocations: [],
    })
    const report = renderFindingReport([rich, minimal])
    assert.match(report, /Severity: Critical · Status: confirmed/)
    assert.match(report, /Suggested fix: Guard null/)
    assert.match(report, /```suggestion\nif \(!x\) return\n```/)
    assert.match(report, /Related locations: src\/other\.ts:9/)
    assert.match(report, /Independent verification: Unavailable\./)
    assert.match(report, /<summary>Structured finding data<\/summary>/)
  })
})

describe('candidateRows and parseCandidate', () => {
  it('extracts candidate rows from arrays or wrapper objects only', () => {
    assert.deepEqual(candidateRows([1, 2]), [1, 2])
    assert.deepEqual(candidateRows({ findings: [3] }), [3])
    assert.equal(candidateRows(null), undefined)
    assert.equal(candidateRows({ findings: 'not-array' }), undefined)
  })

  it('validates every field of a candidate', () => {
    assert.equal(parseCandidate('bad').error, 'expected an object')
    assert.equal(
      parseCandidate({ ...makeCandidate(), severity: 'urgent' }).error,
      'severity must be a known value',
    )
    assert.equal(
      parseCandidate({ ...makeCandidate(), line: 0 }).error,
      'line must be a positive integer',
    )
    assert.equal(
      parseCandidate({ ...makeCandidate(), line: 1.5 }).error,
      'line must be a positive integer',
    )
    assert.equal(
      parseCandidate({ ...makeCandidate(), claim: '   ' }).error,
      'claim must be a non-empty string',
    )
    assert.equal(
      parseCandidate({ ...makeCandidate(), suggestedFix: 123 }).error,
      'suggestedFix must be a string when present',
    )
    assert.equal(
      parseCandidate({ ...makeCandidate(), suggestion: 456 }).error,
      'suggestion must be a string when present',
    )
    const valid = parseCandidate(makeCandidate())
    assert.equal(valid.error, undefined)
    assert.equal(valid.candidate?.line, 42)
  })
})

describe('validateFindingSuggestions', () => {
  it('keeps suggestions only on added lines in the patch', () => {
    const patch = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -10,3 +10,4 @@',
      ' context line',
      '-removed line',
      '+added line',
      '@@ malformed hunk header',
      '+ignored line zero',
    ].join('\n')

    const onAdded = makeFinding({
      file: 'src/a.ts',
      line: 11,
      suggestion: 'const ok = true',
    })
    const onContext = makeFinding({
      file: 'src/a.ts',
      line: 10,
      suggestion: 'should be stripped',
    })
    const withoutSuggestion = makeFinding({
      file: 'src/a.ts',
      line: 99,
      suggestion: undefined,
    })

    const validated = validateFindingSuggestions(
      [onAdded, onContext, withoutSuggestion],
      patch,
    )
    assert.equal(validated[0]?.suggestion, 'const ok = true')
    assert.equal(validated[1]?.suggestion, undefined)
    assert.equal(validated[2], withoutSuggestion)
  })
})

describe('helpers and attachRebuttalNotes', () => {
  it('normalizes root causes, ranks severities, and capitalizes strings', () => {
    assert.equal(normalizeRootCause('  Foo--Bar_123! '), 'foo bar 123')
    assert.equal(findingId({ rootCause: 'A/B' }), 'a b')
    assert.equal(severityRank('critical'), 4)
    assert.equal(severityRank('high'), 3)
    assert.equal(severityRank('medium'), 2)
    assert.equal(severityRank('low'), 1)
    assert.equal(capitalize('high'), 'High')
  })

  it('attaches valid rebuttal notes and ignores malformed rebuttal outputs', () => {
    const f1 = makeFinding({ id: 'f1', verifierReason: 'Initial.' })
    const f2 = makeFinding({ id: 'f2', verifierReason: undefined })
    const f3 = makeFinding({ id: 'f3', verifierReason: 'Unchanged.' })

    assert.deepEqual(attachRebuttalNotes([f1], '{bad'), [f1])
    assert.deepEqual(attachRebuttalNotes([f1], '{"rebuttals":null}'), [f1])

    const updated = attachRebuttalNotes(
      [f1, f2, f3],
      JSON.stringify({
        rebuttals: [
          null,
          { id: 'f1', response: 'Still risky' },
          { id: 'f2', response: 'Needs guard' },
          { id: 'f3', response: '   ' },
        ],
      }),
    )
    assert.equal(updated[0]?.verifierReason, 'Initial. Rebuttal: Still risky')
    assert.equal(updated[1]?.verifierReason, 'Rebuttal: Needs guard')
    assert.equal(updated[2]?.verifierReason, 'Unchanged.')
  })
})
