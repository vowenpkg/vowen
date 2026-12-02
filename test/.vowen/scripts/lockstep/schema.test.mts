import assert from 'node:assert/strict'
import test from 'node:test'
import { Value } from '@sinclair/typebox/value'

import {
  LockstepManifestSchema,
  RowSchema,
} from '../../../../.vowen/scripts/lockstep/schema.mts'
import type {
  FeatureParityRow,
  FileForkRow,
  LangParityRow,
  LockstepManifest,
  PortStatus,
  Row,
  Site,
  SpecConformanceRow,
  Upstream,
  VersionPinRow,
} from '../../../../.vowen/scripts/lockstep/schema.mts'

const VALID_SHA = '0123456789abcdef0123456789abcdef01234567'

test('RowSchema validates all five row kinds with required and optional fields', () => {
  const fileFork: FileForkRow = {
    conformance_test: 'test/fork.test.mts',
    criticality: 7,
    deviations: ['adapt import paths'],
    forked_at_sha: VALID_SHA,
    id: 'api/findNodeAt',
    kind: 'file-fork',
    local: 'src/fork.mts',
    mirror: true,
    notes: 'synced on release',
    upstream: 'acorn',
    upstream_path: 'src/find.js',
  }

  const versionPin: VersionPinRow = {
    id: 'pin-acorn',
    kind: 'version-pin',
    materialization: 'sparse',
    pinned_sha: VALID_SHA,
    pinned_tag: 'v8.12.0',
    sparse_cone: ['acorn/src'],
    upgrade_policy: 'major-gate',
    upstream: 'acorn',
    verification: {
      inputs: ['package.json'],
      script: 'scripts/verify.mts',
      timeout_seconds: 60,
    },
  }

  const featureParity: FeatureParityRow = {
    code_patterns: ['export function parse'],
    criticality: 9,
    fixture_check: {
      diff_tolerance: 'line-by-line',
      fixture_path: 'test/fixtures/in.txt',
      snapshot_path: 'test/fixtures/out.snap',
    },
    id: 'parser-parity',
    kind: 'feature-parity',
    local_area: 'src/parser',
    test_area: 'test/parser',
    test_patterns: ['test\\('],
    upstream: 'acorn',
  }

  const specConformance: SpecConformanceRow = {
    id: 'ecma-2024',
    kind: 'spec-conformance',
    local_impl: 'src/spec.mts',
    spec_path: 'spec.html',
    spec_version: 'ECMAScript-2024',
    upstream: 'tc39',
  }

  const tsPort: PortStatus = {
    note: 'primary port',
    path: 'packages/ts',
    status: 'implemented',
  }
  const goPort: PortStatus = {
    reason: 'not applicable',
    status: 'opt-out',
  }
  const langParity: LangParityRow = {
    assertions: [{ kind: 'presence', symbol: 'parse' }],
    category: 'parser',
    description: 'Range parsing behavior across language ports.',
    id: 'range-parsing',
    kind: 'lang-parity',
    matrix_files: ['lockstep-lang-parser.json'],
    name: 'Range parsing',
    ports: { go: goPort, ts: tsPort },
  }

  const rows: Row[] = [
    fileFork,
    versionPin,
    featureParity,
    specConformance,
    langParity,
  ]
  for (const row of rows) {
    assert.equal(Value.Check(RowSchema, row), true, `expected ${row.id} valid`)
  }
})

test('RowSchema rejects invalid SHAs, IDs, empty deviations, and extra properties', () => {
  assert.equal(
    Value.Check(RowSchema, {
      deviations: ['only one'],
      forked_at_sha: 'short-sha',
      id: 'valid-id',
      kind: 'file-fork',
      local: 'src/a.mts',
      upstream: 'u',
      upstream_path: 'a.js',
    }),
    false,
  )

  assert.equal(
    Value.Check(RowSchema, {
      deviations: [],
      forked_at_sha: VALID_SHA,
      id: 'valid-id',
      kind: 'file-fork',
      local: 'src/a.mts',
      upstream: 'u',
      upstream_path: 'a.js',
    }),
    false,
  )

  assert.equal(
    Value.Check(RowSchema, {
      id: 'BadUpperId',
      kind: 'version-pin',
      upgrade_policy: 'locked',
      upstream: 'u',
    }),
    false,
  )

  assert.equal(
    Value.Check(RowSchema, {
      extraField: true,
      id: 'pin-ok',
      kind: 'version-pin',
      upgrade_policy: 'locked',
      upstream: 'u',
    }),
    false,
  )

  assert.equal(
    Value.Check(RowSchema, {
      criticality: 0,
      id: 'feat-bad-crit',
      kind: 'feature-parity',
      local_area: 'src/feat',
      upstream: 'u',
    }),
    false,
  )

  assert.equal(
    Value.Check(RowSchema, {
      id: 'unknown-kind',
      kind: 'not-a-kind',
    }),
    false,
  )
})

test('LockstepManifestSchema validates manifests and rejects invalid upstreams or missing rows', () => {
  const upstream: Upstream = {
    repo: 'https://github.com/example/repo',
    submodule: 'vendor/repo',
  }
  const site: Site = {
    language: 'typescript',
    path: 'packages/ts',
  }

  const manifest: LockstepManifest = {
    $schema: '../vowen/lockstep.schema.json',
    area: 'core',
    description: 'Tracks upstream sync.',
    includes: ['lockstep-extra.json'],
    rows: [
      {
        id: 'pin-repo',
        kind: 'version-pin',
        materialization: 'full',
        upgrade_policy: 'track-latest',
        upstream: 'example',
      },
    ],
    sites: { ts: site },
    upstreams: { example: upstream },
  }

  assert.equal(Value.Check(LockstepManifestSchema, manifest), true)
  assert.equal(Value.Check(LockstepManifestSchema, { rows: [] }), true)

  assert.equal(
    Value.Check(LockstepManifestSchema, {
      rows: [],
      upstreams: {
        bad: {
          repo: 'http://',
          submodule: 'vendor/bad',
        },
      },
    }),
    false,
  )

  assert.equal(Value.Check(LockstepManifestSchema, {}), false)
})
