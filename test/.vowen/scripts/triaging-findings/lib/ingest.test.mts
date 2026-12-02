import assert from 'node:assert/strict'
import test from 'node:test'

import {
  FIELD_ALIASES,
  ingest,
  ingestOrder,
  isUnlocatable,
  normalizeConfidence,
  normalizeRecord,
  pullField,
  unlocatableEnvelope,
} from '../../../../../.vowen/scripts/triaging-findings/lib/ingest.mts'

test('FIELD_ALIASES exposes canonical fields with preference-ordered keys', () => {
  assert.deepEqual(FIELD_ALIASES['file'], ['file', 'path', 'filename'])
  assert.deepEqual(FIELD_ALIASES['line'], ['line', 'line_number', 'lineno'])
  assert.ok(Array.isArray(FIELD_ALIASES['title']))
})

test('pullField resolves direct aliases, skips empty values, falls back to nested and unknown canonicals', () => {
  const record = {
    title: '',
    name: null,
    summary: 'Fallback summary',
    file: undefined,
    path: '',
    location: { file: 'src/app.ts', line: 42 },
    custom_key: 'custom-val',
  }

  assert.equal(pullField(record, 'title'), 'Fallback summary')
  assert.equal(pullField(record, 'file'), 'src/app.ts')
  assert.equal(pullField(record, 'line'), 42)
  assert.equal(pullField(record, 'custom_key'), 'custom-val')
  assert.equal(pullField(record, 'recommendation'), undefined)

  // Nested path stops cleanly when an intermediate value is null or primitive.
  assert.equal(pullField({ location: null }, 'file'), undefined)
  assert.equal(pullField({ location: 'src/x.ts' }, 'file'), undefined)
  assert.equal(
    pullField({ location: { file: '', line: null } }, 'file'),
    undefined,
  )
  assert.equal(pullField({ location: { line: undefined } }, 'line'), undefined)
})

test('normalizeConfidence scales [0,1], 1-10, and 1-100 values and clamps/rejects invalid input', () => {
  assert.equal(normalizeConfidence(undefined), undefined)
  assert.equal(normalizeConfidence('0.9'), undefined)
  assert.equal(normalizeConfidence(Number.NaN), undefined)
  assert.equal(normalizeConfidence(Number.POSITIVE_INFINITY), undefined)

  assert.equal(normalizeConfidence(-0.5), 0)
  assert.equal(normalizeConfidence(0), 0)
  assert.equal(normalizeConfidence(0.75), 0.75)
  assert.equal(normalizeConfidence(1), 1)

  assert.equal(normalizeConfidence(8), 0.8)
  assert.equal(normalizeConfidence(7.55), 0.76)

  assert.equal(normalizeConfidence(85), 0.85)
  assert.equal(normalizeConfidence(85.4), 0.85)
  assert.equal(normalizeConfidence(100), 1)

  assert.equal(normalizeConfidence(150), 1)
})

test('normalizeRecord coerces field types and computes sorted missing_fields', () => {
  const full = normalizeRecord(
    {
      cwe: 79,
      details: 'Unsanitized input reaches sink',
      poc: 'GET /?q=<script>',
      path: 'src/render.ts',
      lineno: ' 128 ',
      requirements: ['user input', 42, 'unauthenticated'],
      fix: 'Escape output',
      score: 90,
      priority: 'HIGH',
      message: 'Reflected XSS',
    },
    'f001',
    'semgrep',
  )

  assert.deepEqual(full, {
    category: '79',
    description: 'Unsanitized input reaches sink',
    exploit_scenario: 'GET /?q=<script>',
    file: 'src/render.ts',
    id: 'f001',
    line: 128,
    missing_fields: [],
    preconditions: ['user input', 'unauthenticated'],
    recommendation: 'Escape output',
    scanner_confidence: 0.9,
    severity: 'HIGH',
    source: 'semgrep',
    title: 'Reflected XSS',
  })

  // Coerces scalar preconditions and drops invalid line / non-string scalars.
  const partial = normalizeRecord(
    {
      file: 'src/auth.ts',
      line: 'not-a-line',
      category: true,
      preconditions: 'admin session',
    },
    'f002',
    'manual',
  )
  assert.equal(partial.line, undefined)
  assert.equal(partial.category, undefined)
  assert.deepEqual(partial.preconditions, ['admin session'])
  assert.deepEqual(partial.missing_fields, [
    'category',
    'description',
    'exploit_scenario',
    'line',
    'recommendation',
    'scanner_confidence',
    'severity',
    'title',
  ])

  const coercedNumberPrecondition = normalizeRecord(
    {
      file: 'src/num.ts',
      line: 15,
      preconditions: 123,
    },
    'f003',
    'manual',
  )
  assert.equal(coercedNumberPrecondition.line, 15)
  assert.deepEqual(coercedNumberPrecondition.preconditions, ['123'])

  const invalidPrecondition = normalizeRecord(
    {
      line: Number.POSITIVE_INFINITY,
      preconditions: { nested: true },
    },
    'f004',
    'manual',
  )
  assert.equal(invalidPrecondition.line, undefined)
  assert.equal(invalidPrecondition.preconditions, undefined)
  assert.equal(invalidPrecondition.missing_fields.length, 10)
})

test('isUnlocatable and unlocatableEnvelope enforce the fixed unlocatable verdict shape', () => {
  const missingFile = normalizeRecord({ title: 'No path' }, 'f001', 'scan')
  assert.equal(isUnlocatable(missingFile), true)
  assert.equal(isUnlocatable({ ...missingFile, file: '' }), true)
  assert.equal(isUnlocatable({ ...missingFile, file: 'src/a.ts' }), false)

  assert.deepEqual(unlocatableEnvelope(missingFile), {
    ...missingFile,
    confidence: 0,
    rationale:
      'no source location in input; cannot verify statically; human review required',
    refute_reasons: ['doesnt_exist'],
    verdict: 'false_positive',
    verify_verdict: 'needs_manual_test',
  })
})

test('ingestOrder preserves order when confidence is sparse and sorts descending when majority have confidence', () => {
  const sparse = [{ id: 1, confidence: 0.2 }, { id: 2 }, { id: 3 }]
  assert.deepEqual(
    ingestOrder(sparse).map(r => r['id']),
    [1, 2, 3],
  )
  assert.deepEqual(ingestOrder([]), [])

  const equalSplit = [{ id: 1, confidence: 0.1 }, { id: 2 }]
  assert.deepEqual(
    ingestOrder(equalSplit).map(r => r['id']),
    [1, 2],
  )

  const majorityWithConf = [
    { id: 'low', confidence: 0.3 },
    { id: 'none' },
    { id: 'high', score: 95 },
    { id: 'mid', certainty: 6 },
  ]
  assert.deepEqual(
    ingestOrder(majorityWithConf).map(r => r['id']),
    ['high', 'mid', 'low', 'none'],
  )
})

test('ingest assigns sequential f-ids, orders by confidence when applicable, and wraps unlocatables', () => {
  const findings = ingest(
    [
      { file: 'src/low.ts', title: 'Low', confidence: 0.2 },
      { title: 'Missing location', confidence: 0.9 },
      { file: 'src/high.ts', title: 'High', confidence: 0.8 },
    ],
    'scanner-x',
  )

  assert.equal(findings.length, 3)
  assert.equal(findings[0]?.id, 'f001')
  assert.equal(findings[0]?.title, 'Missing location')
  assert.equal(findings[0]?.verdict, 'false_positive')
  assert.equal(findings[0]?.verify_verdict, 'needs_manual_test')

  assert.equal(findings[1]?.id, 'f002')
  assert.equal(findings[1]?.file, 'src/high.ts')
  assert.equal(findings[1]?.verdict, undefined)

  assert.equal(findings[2]?.id, 'f003')
  assert.equal(findings[2]?.file, 'src/low.ts')
})
