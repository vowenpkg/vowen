import assert from 'node:assert/strict'
import test from 'node:test'

import {
  applyScores,
  assignIds,
  buildEnvelope,
  dropEmpty,
  lightDedupe,
  lowConfidenceCount,
  normalizeScore,
  renderMarkdown,
  summarizeHandback,
} from '../../../../../.vowen/scripts/scanning-vulns/lib/collate.mts'
import type {
  Finding,
  Score,
  VulnFindings,
} from '../../../../../.vowen/scripts/scanning-vulns/lib/collate.mts'

function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    category: 'injection',
    confidence: 0.7,
    description: 'User input reaches query.',
    file: 'src/a.ts',
    line: 10,
    severity: 'MEDIUM',
    title: 'SQL injection',
    ...overrides,
  }
}

test('dropEmpty removes findings missing file, title, or nullish entries', () => {
  const valid = makeFinding()
  const missingFile = makeFinding({ file: '' })
  const missingTitle = makeFinding({ title: '' })
  const input = [
    valid,
    missingFile,
    missingTitle,
    undefined as unknown as Finding,
  ]

  assert.deepEqual(dropEmpty(input), [valid])
  assert.deepEqual(dropEmpty([]), [])
})

test('lightDedupe collapses matching file:line:category case-insensitively and keeps longest description', () => {
  const shortDesc = makeFinding({
    category: 'XSS',
    description: 'short',
    file: 'src/a.ts',
    line: 12,
  })
  const longDesc = makeFinding({
    category: 'xss',
    description: 'much longer description',
    file: 'src/a.ts',
    line: 12,
  })
  const shorterAfterLong = makeFinding({
    category: 'Xss',
    description: 'tiny',
    file: 'src/a.ts',
    line: 12,
  })
  const noLineA = makeFinding({
    category: 'auth',
    description: 'first',
    file: 'src/b.ts',
    line: undefined,
  })
  const noLineB = makeFinding({
    category: 'AUTH',
    description: 'second',
    file: 'src/b.ts',
    line: undefined,
  })
  const distinctLine = makeFinding({
    category: 'xss',
    description: 'other line',
    file: 'src/a.ts',
    line: 13,
  })

  const res = lightDedupe([
    shortDesc,
    longDesc,
    shorterAfterLong,
    noLineA,
    noLineB,
    distinctLine,
  ])

  assert.equal(res.duplicates, 3)
  assert.deepEqual(res.findings, [longDesc, noLineB, distinctLine])
})

test('assignIds sorts by severity, file, line and assigns F-NNN ids without mutating inputs', () => {
  const fLow = makeFinding({ file: 'a.ts', line: 1, severity: 'LOW' })
  const fHighB = makeFinding({ file: 'b.ts', line: 5, severity: 'HIGH' })
  const fHighANoLine = makeFinding({
    file: 'a.ts',
    line: undefined,
    severity: 'HIGH',
  })
  const fHighALine10 = makeFinding({ file: 'a.ts', line: 10, severity: 'HIGH' })
  const fMed = makeFinding({ file: 'a.ts', line: 2, severity: 'MEDIUM' })

  const input = [fLow, fHighB, fHighALine10, fHighANoLine, fMed]
  const result = assignIds(input)

  assert.deepEqual(
    result.map(f => [f.id, f.severity, f.file, f.line]),
    [
      ['F-001', 'HIGH', 'a.ts', undefined],
      ['F-002', 'HIGH', 'a.ts', 10],
      ['F-003', 'HIGH', 'b.ts', 5],
      ['F-004', 'MEDIUM', 'a.ts', 2],
      ['F-005', 'LOW', 'a.ts', 1],
    ],
  )
  assert.equal(Object.getPrototypeOf(result[0]), null)
  assert.equal(fLow.id, undefined)
})

test('normalizeScore clamps to [1, 10] and rounds to 2 decimals', () => {
  assert.equal(normalizeScore(-3), 0.1)
  assert.equal(normalizeScore(0), 0.1)
  assert.equal(normalizeScore(1), 0.1)
  assert.equal(normalizeScore(7), 0.7)
  assert.equal(normalizeScore(7.55), 0.76)
  assert.equal(normalizeScore(10), 1)
  assert.equal(normalizeScore(25), 1)
})

test('applyScores updates matching findings, leaves unscored intact, and re-sorts/re-ids', () => {
  const f1 = makeFinding({
    confidence: 0.5,
    file: 'b.ts',
    id: 'F-001',
    line: 20,
    severity: 'HIGH',
  })
  const f2 = makeFinding({
    confidence: 0.9,
    file: 'a.ts',
    id: 'F-002',
    line: undefined,
    severity: 'LOW',
  })
  const f3 = makeFinding({
    confidence: 0.5,
    file: 'a.ts',
    id: 'F-003',
    line: 5,
    severity: 'MEDIUM',
  })
  const f4 = makeFinding({
    confidence: 0.9,
    file: 'a.ts',
    id: undefined,
    line: 3,
    severity: 'LOW',
  })
  const f5 = makeFinding({
    confidence: 0.9,
    file: 'b.ts',
    id: 'F-005',
    line: 1,
    severity: 'LOW',
  })

  const scores: Score[] = [
    { confidence: 9, id: 'F-001', reason: 'verified sink' },
    { confidence: 4, id: 'F-003', reason: 'mitigated partially' },
    { confidence: 9, id: 'F-005', reason: 'confirmed' },
  ]

  const result = applyScores([f1, f2, f3, f4, f5], scores)

  assert.deepEqual(
    result.map(f => [
      f.id,
      f.confidence,
      f.severity,
      f.file,
      f.line,
      f.confidence_reason,
    ]),
    [
      ['F-001', 0.9, 'HIGH', 'b.ts', 20, 'verified sink'],
      ['F-002', 0.9, 'LOW', 'a.ts', undefined, undefined],
      ['F-003', 0.9, 'LOW', 'a.ts', 3, undefined],
      ['F-004', 0.9, 'LOW', 'b.ts', 1, 'confirmed'],
      ['F-005', 0.4, 'MEDIUM', 'a.ts', 5, 'mitigated partially'],
    ],
  )
})

test('lowConfidenceCount counts strictly below threshold with default 0.4', () => {
  const findings = [
    makeFinding({ confidence: 0.1 }),
    makeFinding({ confidence: 0.39 }),
    makeFinding({ confidence: 0.4 }),
    makeFinding({ confidence: 0.8 }),
  ]

  assert.equal(lowConfidenceCount(findings), 2)
  assert.equal(lowConfidenceCount(findings, 0.5), 3)
  assert.equal(lowConfidenceCount([]), 0)
})

test('buildEnvelope computes severity and low-confidence summary counts', () => {
  const findings = [
    makeFinding({ confidence: 0.9, id: 'F-001', severity: 'HIGH' }),
    makeFinding({ confidence: 0.2, id: 'F-002', severity: 'MEDIUM' }),
    makeFinding({ confidence: 0.3, id: 'F-003', severity: 'LOW' }),
    makeFinding({ confidence: 0.7, id: 'F-004', severity: 'LOW' }),
  ]

  const env = buildEnvelope({
    findings,
    focusAreas: ['auth', 'injection'],
    scannedAt: '2026-01-01T00:00:00Z',
    target: './pkg',
  })

  assert.deepEqual(env, {
    findings,
    focus_areas: ['auth', 'injection'],
    scanned_at: '2026-01-01T00:00:00Z',
    summary: {
      high: 1,
      low: 2,
      low_confidence: 2,
      medium: 1,
      total: 4,
    },
    target: './pkg',
  })
  assert.notEqual(env.findings, findings)
})

test('renderMarkdown formats summary table, optional sections, and missing line/id fallbacks', () => {
  const fullFinding = makeFinding({
    confidence: 0.9,
    confidence_reason: 'Direct flow',
    description: 'Unsanitized SQL.',
    exploit_scenario: 'Send quote in id.',
    file: 'src/db.ts',
    id: 'F-001',
    line: 42,
    recommendation: 'Use parameterized queries.',
    severity: 'HIGH',
    title: 'SQLi',
  })
  const minimalFinding = makeFinding({
    confidence: 0.3,
    description: 'Missing header.',
    file: 'src/app.ts',
    id: undefined,
    line: undefined,
    severity: 'LOW',
    title: 'Header issue',
  })
  const env: VulnFindings = buildEnvelope({
    findings: [fullFinding, minimalFinding],
    focusAreas: ['injection'],
    scannedAt: '2026-01-01T00:00:00Z',
    target: 'repo',
  })

  const md = renderMarkdown(env)
  assert.match(md, /^# Vulnerability findings — repo\n/u)
  assert.match(
    md,
    /Scanned 2026-01-01T00:00:00Z · 2 findings \(1 high \/ 0 medium \/ 1 low; 1 low-confidence\) across 1 focus area\(s\)\./u,
  )
  assert.match(
    md,
    /\| F-001 \| HIGH \| injection \| src\/db\.ts:42 \| SQLi \|/u,
  )
  assert.match(
    md,
    /\| \? \| LOW \| injection \| src\/app\.ts \| Header issue \|/u,
  )
  assert.match(md, /### F-001 — SQLi/u)
  assert.match(md, /\*\*Exploit scenario\*\*: Send quote in id\./u)
  assert.match(md, /\*\*Recommendation\*\*: Use parameterized queries\./u)
  assert.match(md, /\*\*Confidence\*\*: Direct flow/u)
  assert.match(md, /### \? — Header issue/u)
  assert.match(md, /\*\*location\*\*: `src\/app\.ts`/u)
  assert.ok(md.endsWith('\n'))
})

test('summarizeHandback formats count line and caps top findings at 3', () => {
  const findings = [
    makeFinding({ confidence: 0.9, file: 'a.ts', id: 'F-001', line: 1 }),
    makeFinding({
      confidence: 0.8,
      file: 'b.ts',
      id: 'F-002',
      line: undefined,
    }),
    makeFinding({ confidence: 0.7, file: 'c.ts', id: undefined, line: 3 }),
    makeFinding({ confidence: 0.6, file: 'd.ts', id: 'F-004', line: 4 }),
  ]
  const env = buildEnvelope({
    findings,
    focusAreas: ['a', 'b'],
    scannedAt: '2026-01-01T00:00:00Z',
    target: 'pkg',
  })

  const out = summarizeHandback(env, 12)
  const lines = out.split('\n')
  assert.equal(lines.length, 4)
  assert.equal(
    lines[0],
    '4 finding(s) — 0 high / 4 medium / 0 low (0 low-confidence), across 2 focus area(s), from 12 source file(s).',
  )
  assert.equal(lines[1], '  F-001 (0.9) SQL injection — a.ts:1')
  assert.equal(lines[2], '  F-002 (0.8) SQL injection — b.ts')
  assert.equal(lines[3], '  ? (0.7) SQL injection — c.ts:3')

  const emptyEnv = buildEnvelope({
    findings: [],
    focusAreas: [],
    scannedAt: '2026-01-01T00:00:00Z',
    target: 'pkg',
  })
  assert.equal(
    summarizeHandback(emptyEnv, 0),
    '0 finding(s) — 0 high / 0 medium / 0 low (0 low-confidence), across 0 focus area(s), from 0 source file(s).',
  )
})
