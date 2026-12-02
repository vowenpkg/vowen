import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  DriftCommit,
  FeatureParityReport,
  FileForkReport,
  LangParityReport,
  Manifest,
  Report,
  ReportBase,
  Severity,
  SpecConformanceReport,
  VersionPinReport,
} from '../../../../.vowen/scripts/lockstep/types.mts'

test('lockstep types module loads and models manifest and all report variants', async () => {
  const mod = await import('../../../../.vowen/scripts/lockstep/types.mts')
  assert.equal(typeof mod, 'object')

  const severities: readonly Severity[] = ['ok', 'drift', 'error']
  const commit: DriftCommit = {
    sha: '0123456789abcdef0123456789abcdef01234567',
    summary: 'upstream change',
  }
  const base: ReportBase = {
    area: 'core',
    id: 'base-row',
    messages: ['ok'],
    severity: severities[0]!,
  }

  const fileFork: FileForkReport = {
    ...base,
    drift: [commit],
    forked_at_sha: commit.sha,
    kind: 'file-fork',
    local: 'src/fork.mts',
    upstream: 'acorn',
    upstream_path: 'src/origin.js',
  }
  const versionPin: VersionPinReport = {
    ...base,
    drift_count: 1,
    head_sha: commit.sha,
    kind: 'version-pin',
    pinned_sha: commit.sha,
    pinned_tag: 'v1.0.0',
    severity: severities[1]!,
    upgrade_policy: 'track-latest',
    upstream: 'acorn',
  }
  const featureParity: FeatureParityReport = {
    ...base,
    code_score: 1,
    criticality: 5,
    fixture_score: 1,
    kind: 'feature-parity',
    local_area: 'src/feat',
    test_score: 1,
    total_score: 1,
    upstream: 'acorn',
  }
  const specConformance: SpecConformanceReport = {
    ...base,
    kind: 'spec-conformance',
    local_impl: 'src/spec.mts',
    severity: severities[2]!,
    spec_path: 'spec.md',
    spec_version: 'ECMAScript-2024',
    upstream: 'tc39',
  }
  const langParity: LangParityReport = {
    ...base,
    category: 'parser',
    kind: 'lang-parity',
    ports: {
      ts: { status: 'implemented' },
    },
  }

  const reports: Report[] = [
    fileFork,
    versionPin,
    featureParity,
    specConformance,
    langParity,
  ]
  const manifest: Manifest = {
    rows: [],
  }

  assert.equal(reports.length, 5)
  assert.equal(manifest.rows.length, 0)
  assert.equal(fileFork.drift[0]?.summary, 'upstream change')
  assert.equal(versionPin.severity, 'drift')
  assert.equal(specConformance.severity, 'error')
})
