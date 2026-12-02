import assert from 'node:assert/strict'
import test from 'node:test'

import { Value } from '@sinclair/typebox/value'

import {
  PathsAllowlistEntrySchema,
  ReleaseLineSchema,
  ReleaseSchema,
} from '../../../../.vowen/scripts/vowen-schema/policy.mts'

test('PathsAllowlistEntrySchema validates required reason and optional fields', () => {
  assert.equal(
    Value.Check(PathsAllowlistEntrySchema, {
      reason: 'External fixture path.',
    }),
    true,
  )
  assert.equal(
    Value.Check(PathsAllowlistEntrySchema, {
      file: 'src/index.ts',
      line: 42,
      pattern: 'dist/',
      reason: 'Intentional dist reference.',
      rule: 'A',
      snippet_hash: 'abcdef012345',
    }),
    true,
  )

  assert.equal(Value.Check(PathsAllowlistEntrySchema, {}), false)
  assert.equal(
    Value.Check(PathsAllowlistEntrySchema, {
      line: '42',
      reason: 'Bad line type.',
    }),
    false,
  )
})

test('ReleaseLineSchema validates release line options and rejects unknown keys', () => {
  assert.equal(Value.Check(ReleaseLineSchema, {}), true)
  assert.equal(
    Value.Check(ReleaseLineSchema, {
      boundaryTag: 'v1.2.3',
      branch: 'origin/v1.x',
      tagPattern: 'v*',
    }),
    true,
  )
  assert.equal(Value.Check(ReleaseLineSchema, { branch: 123 }), false)
  assert.equal(Value.Check(ReleaseLineSchema, { extra: true }), false)
})

test('ReleaseSchema validates release policy fields and patterns', () => {
  assert.equal(Value.Check(ReleaseSchema, {}), true)
  assert.equal(
    Value.Check(ReleaseSchema, {
      artifactWorkflow: '.github/workflows/publish-npm.yml',
      changelog: false,
      ghcrWorkflow: 'publish-ghcr.yaml',
      github: false,
      githubAssetWorkflow: 'release_assets-1.yml',
      latestDistTagBranch: 'release/v2',
      publishedPackages: ['@example/pkg'],
      releaseLine: {
        branch: 'origin/main',
        tagPattern: 'v*',
      },
      versionPolicy: 'patch-only',
      versionSource: 'packages/core/package.json',
    }),
    true,
  )
  assert.equal(
    Value.Check(ReleaseSchema, {
      publishedPackages: [],
      versionPolicy: 'standard',
    }),
    true,
  )

  assert.equal(
    Value.Check(ReleaseSchema, {
      artifactWorkflow: '.github/workflows/publish.yml\n',
    }),
    false,
  )
  assert.equal(
    Value.Check(ReleaseSchema, {
      artifactWorkflow: 'workflows/publish.yml',
    }),
    false,
  )
  assert.equal(
    Value.Check(ReleaseSchema, {
      githubAssetWorkflow: 'a.yml',
    }),
    true,
  )
  assert.equal(
    Value.Check(ReleaseSchema, {
      githubAssetWorkflow: 'a.ym',
    }),
    false,
  )
  assert.equal(
    Value.Check(ReleaseSchema, {
      githubAssetWorkflow: 'Upper.yml',
    }),
    false,
  )
  assert.equal(
    Value.Check(ReleaseSchema, {
      ghcrWorkflow: 'ghcr.txt',
    }),
    false,
  )
  assert.equal(
    Value.Check(ReleaseSchema, {
      publishedPackages: [''],
    }),
    false,
  )
  assert.equal(
    Value.Check(ReleaseSchema, {
      versionPolicy: 'major-only',
    }),
    false,
  )
  assert.equal(
    Value.Check(ReleaseSchema, {
      versionSource: '',
    }),
    false,
  )
  assert.equal(Value.Check(ReleaseSchema, { unknown: true }), false)
})
