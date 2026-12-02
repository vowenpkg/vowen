import assert from 'node:assert/strict'
import test from 'node:test'

import {
  emitHuman,
  summarize,
} from '../../../../.vowen/scripts/lockstep/report.mts'
import type { AreaSummary } from '../../../../.vowen/scripts/lockstep/report.mts'
import type {
  FeatureParityReport,
  FileForkReport,
  LangParityReport,
  Report,
  SpecConformanceReport,
  VersionPinReport,
} from '../../../../.vowen/scripts/lockstep/types.mts'
import { getDefaultLogger } from '../../../../.vowen/scripts/logger/default.mts'

function mockLoggerMethods(t: test.TestContext) {
  const logger = getDefaultLogger()
  const calls: Array<{ level: string; message: string }> = []
  for (const level of ['info', 'warn', 'fail', 'success'] as const) {
    t.mock.method(logger, level, (message?: unknown) => {
      calls.push({ level, message: String(message ?? '') })
      return logger
    })
  }
  return calls
}

function makeFileForkReport(
  overrides: Partial<FileForkReport> = {},
): FileForkReport {
  return {
    area: 'core',
    drift: [],
    forked_at_sha: '0123456789abcdef0123456789abcdef01234567',
    id: 'fork-row',
    kind: 'file-fork',
    local: 'src/fork.mts',
    messages: [],
    severity: 'ok',
    upstream: 'upstream-a',
    upstream_path: 'lib/origin.js',
    ...overrides,
  }
}

function makeVersionPinReport(
  overrides: Partial<VersionPinReport> = {},
): VersionPinReport {
  return {
    area: 'deps',
    drift_count: 0,
    head_sha: 'fedcba9876543210fedcba9876543210fedcba98',
    id: 'pin-row',
    kind: 'version-pin',
    messages: [],
    pinned_sha: '0123456789abcdef0123456789abcdef01234567',
    pinned_tag: 'v1.2.3',
    severity: 'ok',
    upgrade_policy: 'track-latest',
    upstream: 'upstream-b',
    ...overrides,
  }
}

function makeFeatureParityReport(
  overrides: Partial<FeatureParityReport> = {},
): FeatureParityReport {
  return {
    area: 'parity',
    code_score: 1,
    criticality: 8,
    fixture_score: 0.9,
    id: 'feature-row',
    kind: 'feature-parity',
    local_area: 'src/feature',
    messages: [],
    severity: 'ok',
    test_score: 1,
    total_score: 0.97,
    upstream: 'upstream-c',
    ...overrides,
  }
}

function makeSpecConformanceReport(
  overrides: Partial<SpecConformanceReport> = {},
): SpecConformanceReport {
  return {
    area: 'specs',
    id: 'spec-row',
    kind: 'spec-conformance',
    local_impl: 'src/spec.mts',
    messages: [],
    severity: 'ok',
    spec_path: 'spec.md',
    spec_version: 'ECMAScript-2024',
    upstream: 'upstream-d',
    ...overrides,
  }
}

function makeLangParityReport(
  overrides: Partial<LangParityReport> = {},
): LangParityReport {
  return {
    area: 'lang',
    category: 'parser',
    id: 'lang-row',
    kind: 'lang-parity',
    messages: [],
    ports: {
      go: { status: 'implemented' },
      rust: { reason: 'not needed yet', status: 'opt-out' },
      ts: { status: 'opt-out' },
    },
    severity: 'ok',
    ...overrides,
  }
}

test('summarize aggregates counts per area and sorts alphabetically', () => {
  assert.deepEqual(summarize([]), [])

  const reports: Report[] = [
    makeFileForkReport({ area: 'zeta', severity: 'ok' }),
    makeVersionPinReport({ area: 'alpha', severity: 'drift' }),
    makeFeatureParityReport({ area: 'zeta', severity: 'error' }),
    makeSpecConformanceReport({ area: 'alpha', severity: 'ok' }),
    makeLangParityReport({ area: 'zeta', severity: 'drift' }),
  ]

  const expected: AreaSummary[] = [
    { area: 'alpha', drift: 1, error: 0, ok: 1, total: 2 },
    { area: 'zeta', drift: 1, error: 1, ok: 1, total: 3 },
  ]
  assert.deepEqual(summarize(reports), expected)
})

test('emitHuman formats all report kinds, severities, and returns exit code 0 when clean', t => {
  const calls = mockLoggerMethods(t)

  const reports: Report[] = [
    makeFileForkReport({
      messages: ['synced with upstream'],
    }),
    makeVersionPinReport({
      pinned_sha: undefined,
      pinned_tag: undefined,
    }),
    makeFeatureParityReport(),
    makeSpecConformanceReport(),
    makeLangParityReport(),
  ]
  const summaries = summarize(reports)
  const code = emitHuman(reports, summaries)

  assert.equal(code, 0)
  assert.ok(
    calls.some(
      c =>
        c.level === 'info' &&
        c.message === 'lockstep — 5 row(s) across 5 area(s)',
    ),
  )
  assert.ok(
    calls.some(
      c =>
        c.level === 'info' &&
        c.message.includes('upstream-a:lib/origin.js @ 0123456789ab'),
    ),
  )
  assert.ok(
    calls.some(
      c =>
        c.level === 'info' &&
        c.message ===
          '  upstream: upstream-b @ (unresolved), policy=track-latest',
    ),
  )
  assert.ok(
    calls.some(
      c =>
        c.level === 'info' &&
        c.message === '  scores: code=1 test=1 fixture=0.9 total=0.97',
    ),
  )
  assert.ok(
    calls.some(
      c =>
        c.level === 'info' &&
        c.message ===
          '  upstream: upstream-d, local_impl: src/spec.mts, spec_version: ECMAScript-2024',
    ),
  )
  assert.ok(
    calls.some(c => c.level === 'info' && c.message === '    go: implemented'),
  )
  assert.ok(
    calls.some(
      c =>
        c.level === 'info' &&
        c.message === '    rust: opt-out (not needed yet)',
    ),
  )
  assert.ok(
    calls.some(c => c.level === 'info' && c.message === '    ts: opt-out ()'),
  )
  assert.ok(
    calls.some(
      c => c.level === 'info' && c.message === '  synced with upstream',
    ),
  )
  assert.equal(calls.filter(c => c.level === 'success').length, 5)
})

test('emitHuman prints file-fork drift commits, version-pin tag/sha, and returns 2 on drift', t => {
  const calls = mockLoggerMethods(t)

  const reports: Report[] = [
    makeFileForkReport({
      drift: [
        {
          sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          summary: 'fix edge case',
        },
      ],
      messages: ['1 upstream commit(s) since fork'],
      severity: 'drift',
    }),
    makeVersionPinReport({
      messages: ['new release available'],
      severity: 'drift',
    }),
  ]

  const code = emitHuman(reports, summarize(reports))

  assert.equal(code, 2)
  assert.ok(
    calls.some(
      c =>
        c.level === 'warn' && c.message === '  1 upstream commit(s) since fork',
    ),
  )
  assert.ok(
    calls.some(
      c => c.level === 'info' && c.message === '    aaaaaaaaaaaa fix edge case',
    ),
  )
  assert.ok(
    calls.some(
      c =>
        c.level === 'info' &&
        c.message ===
          '  upstream: upstream-b @ 0123456789ab (v1.2.3), policy=track-latest',
    ),
  )
})

test('emitHuman returns 1 when any report has error severity even alongside drift', t => {
  const calls = mockLoggerMethods(t)

  const reports: Report[] = [
    makeSpecConformanceReport({
      messages: ['spec updated upstream'],
      severity: 'drift',
    }),
    makeFeatureParityReport({
      messages: ['missing local_area'],
      severity: 'error',
    }),
  ]

  const code = emitHuman(reports, summarize(reports))

  assert.equal(code, 1)
  assert.ok(
    calls.some(c => c.level === 'fail' && c.message === '  missing local_area'),
  )
  assert.ok(
    calls.some(
      c => c.level === 'warn' && c.message === '  spec updated upstream',
    ),
  )
})
