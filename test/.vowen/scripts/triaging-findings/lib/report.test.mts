import assert from 'node:assert/strict'
import test from 'node:test'

import {
  assertEveryFindingOnce,
  buildTriageEnvelope,
  computeSummary,
  sortFindings,
  terminalSummary,
} from '../../../../../.vowen/scripts/triaging-findings/lib/report.mts'
import type { TriagedFinding } from '../../../../../.vowen/scripts/triaging-findings/lib/report.mts'

test('sortFindings orders by verdict, then severity/confidence/alignment for true positives, then id', () => {
  const input: TriagedFinding[] = [
    { id: 'f009', verdict: 'false_positive' },
    { id: 'f002', verdict: 'false_positive' },
    { id: 'f008', verdict: 'duplicate', duplicate_of: 'f001' },
    { id: 'f004', verdict: 'duplicate', duplicate_of: 'f001' },
    {
      id: 'f010',
      verdict: 'true_positive',
      severity: 'LOW',
      confidence: 0.99,
    },
    {
      id: 'f011',
      verdict: 'true_positive',
      severity: undefined,
      confidence: 0.99,
    },
    {
      id: 'f005',
      verdict: 'true_positive',
      severity: 'HIGH',
      confidence: 0.8,
      severity_alignment: 0.5,
    },
    {
      id: 'f006',
      verdict: 'true_positive',
      severity: 'HIGH',
      confidence: 0.8,
      severity_alignment: 0.9,
    },
    {
      id: 'f003',
      verdict: 'true_positive',
      severity: 'HIGH',
      confidence: 0.95,
    },
    {
      id: 'f007',
      verdict: 'true_positive',
      severity: 'HIGH',
      confidence: 0.8,
      severity_alignment: 0.5,
    },
    {
      id: 'f001',
      verdict: 'true_positive',
      severity: 'HIGH',
      confidence: 0.8,
      severity_alignment: 0.5,
    },
    {
      id: 'f012',
      verdict: 'true_positive',
      severity: 'MEDIUM',
    },
    {
      id: 'f013',
      verdict: 'true_positive',
      severity: undefined,
    },
  ]

  const sorted = sortFindings(input)
  assert.deepEqual(
    sorted.map(f => f.id),
    [
      'f003', // HIGH, conf 0.95
      'f006', // HIGH, conf 0.8, align 0.9
      'f001', // HIGH, conf 0.8, align 0.5, id f001
      'f005', // HIGH, conf 0.8, align 0.5, id f005
      'f007', // HIGH, conf 0.8, align 0.5, id f007
      'f012', // MEDIUM
      'f010', // LOW
      'f011', // missing severity, conf 0.99
      'f013', // missing severity, conf default 0
      'f004', // duplicate f004
      'f008', // duplicate f008
      'f002', // false_positive f002
      'f009', // false_positive f009
    ],
  )

  // Equal ids compare as 0 cleanly without mutating input.
  const sameIds: TriagedFinding[] = [
    { id: 'f001', verdict: 'false_positive' },
    { id: 'f001', verdict: 'false_positive' },
  ]
  assert.equal(sortFindings(sameIds).length, 2)
  assert.equal(input[0]?.id, 'f009')
})

test('computeSummary aggregates verdicts, severities, and needs_manual_test', () => {
  const findings: TriagedFinding[] = [
    { id: 'f001', verdict: 'true_positive', severity: 'HIGH' },
    { id: 'f002', verdict: 'true_positive', severity: 'MEDIUM' },
    { id: 'f003', verdict: 'true_positive', severity: 'LOW' },
    { id: 'f004', verdict: 'true_positive', severity: null },
    { id: 'f005', verdict: 'duplicate', duplicate_of: 'f001' },
    {
      id: 'f006',
      verdict: 'false_positive',
      verify_verdict: 'needs_manual_test',
    },
  ]

  assert.deepEqual(computeSummary(findings, 6), {
    by_severity: { HIGH: 1, LOW: 1, MEDIUM: 1 },
    duplicates: 1,
    false_positives: 1,
    input_count: 6,
    needs_manual_test: 1,
    true_positives: 4,
  })
})

test('assertEveryFindingOnce succeeds when exact and throws on duplicated, missing, or extra ids', () => {
  assert.doesNotThrow(() =>
    assertEveryFindingOnce(
      [
        { id: 'f001', verdict: 'true_positive' },
        { id: 'f002', verdict: 'false_positive' },
      ],
      ['f001', 'f002'],
    ),
  )

  assert.throws(
    () =>
      assertEveryFindingOnce(
        [
          { id: 'f001', verdict: 'true_positive' },
          { id: 'f001', verdict: 'duplicate' },
        ],
        ['f001'],
      ),
    /id\(s\) f001 appear more than once/,
  )

  assert.throws(
    () =>
      assertEveryFindingOnce(
        [{ id: 'f001', verdict: 'true_positive' }],
        ['f001', 'f002'],
      ),
    /input id\(s\) f002 are missing from the output/,
  )

  assert.throws(
    () =>
      assertEveryFindingOnce(
        [
          { id: 'f001', verdict: 'true_positive' },
          { id: 'f999', verdict: 'false_positive' },
        ],
        ['f001'],
      ),
    /output id\(s\) f999 were not in the input/,
  )
})

test('buildTriageEnvelope and terminalSummary format counts and optional top HIGH line', () => {
  const envWithHigh = buildTriageEnvelope({
    context: { source: 'semgrep' },
    findings: [
      {
        id: 'f002',
        verdict: 'false_positive',
        verify_verdict: 'needs_manual_test',
      },
      {
        id: 'f001',
        verdict: 'true_positive',
        severity: 'HIGH',
        title: 'SQL injection',
        owner_hint: '@security',
      },
    ],
    inputIds: ['f001', 'f002'],
  })

  assert.equal(envWithHigh.triage_completed, true)
  assert.deepEqual(envWithHigh.triage_context, { source: 'semgrep' })
  assert.equal(envWithHigh.findings[0]?.id, 'f001')
  assert.equal(
    terminalSummary(envWithHigh),
    [
      '2 in → 0 duplicate, 1 false positive, 1 confirmed.',
      'Confirmed by severity: 1 HIGH / 0 MEDIUM / 0 LOW.',
      'Top HIGH: SQL injection — @security.',
      '1 need manual test.',
    ].join('\n'),
  )

  // Missing title and non-string owner_hint fall back to id and '(no owner)'.
  const envHighFallback = buildTriageEnvelope({
    context: {},
    findings: [
      {
        id: 'f003',
        verdict: 'true_positive',
        severity: 'HIGH',
        owner_hint: 123,
      },
    ],
    inputIds: ['f003'],
  })
  assert.match(
    terminalSummary(envHighFallback),
    /Top HIGH: f003 — \(no owner\)\./,
  )

  // No HIGH true positive omits Top HIGH line.
  const envNoHigh = buildTriageEnvelope({
    context: {},
    findings: [
      {
        id: 'f004',
        verdict: 'true_positive',
        severity: 'MEDIUM',
      },
    ],
    inputIds: ['f004'],
  })
  assert.equal(
    terminalSummary(envNoHigh),
    [
      '1 in → 0 duplicate, 0 false positive, 1 confirmed.',
      'Confirmed by severity: 0 HIGH / 1 MEDIUM / 0 LOW.',
      '0 need manual test.',
    ].join('\n'),
  )
})
