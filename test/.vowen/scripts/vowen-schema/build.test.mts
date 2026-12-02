import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Value } from '@sinclair/typebox/value'

import {
  BuildFromSchema,
  BuildRuntimeSchema,
  BuildSchema,
  BuildTypeSchema,
  RepoSchema,
  SecondarySchema,
} from '../../../../.vowen/scripts/vowen-schema/build.mts'

describe('RepoSchema', () => {
  it('accepts solo and mono and rejects others', () => {
    assert.equal(Value.Check(RepoSchema, { type: 'solo' }), true)
    assert.equal(Value.Check(RepoSchema, { type: 'mono' }), true)
    assert.equal(Value.Check(RepoSchema, { type: 'hybrid' }), false)
    assert.equal(Value.Check(RepoSchema, { type: 'solo', extra: 1 }), false)
  })
})

describe('Build enums', () => {
  it('validates BuildFromSchema values', () => {
    for (const from of [
      'npm-registry',
      'github-release',
      'ghcr',
      'crates-registry',
      'go-registry',
      'github-action',
    ]) {
      assert.equal(Value.Check(BuildFromSchema, from), true)
    }
    assert.equal(Value.Check(BuildFromSchema, 'unknown'), false)
  })

  it('validates BuildTypeSchema values', () => {
    for (const type of ['js', 'addon', 'binary', 'rust', 'go']) {
      assert.equal(Value.Check(BuildTypeSchema, type), true)
    }
    assert.equal(Value.Check(BuildTypeSchema, 'python'), false)
  })

  it('validates BuildRuntimeSchema values', () => {
    for (const runtime of ['node', 'bun', 'deno']) {
      assert.equal(Value.Check(BuildRuntimeSchema, runtime), true)
    }
    assert.equal(Value.Check(BuildRuntimeSchema, 'browser'), false)
  })
})

describe('BuildSchema and SecondarySchema', () => {
  it('accepts minimal and full BuildSchema', () => {
    assert.equal(
      Value.Check(BuildSchema, { from: 'npm-registry', type: 'js' }),
      true,
    )
    assert.equal(
      Value.Check(BuildSchema, {
        from: 'npm-registry',
        type: 'js',
        bundlesVendoredDeps: true,
        runtime: 'node',
        coverageArtifacts: ['dist/index.js', 'packages/core/dist'],
      }),
      true,
    )
  })

  it('rejects invalid coverageArtifacts and unknown properties on BuildSchema', () => {
    assert.equal(
      Value.Check(BuildSchema, {
        from: 'npm-registry',
        type: 'js',
        coverageArtifacts: [],
      }),
      false,
    )
    assert.equal(
      Value.Check(BuildSchema, {
        from: 'npm-registry',
        type: 'js',
        coverageArtifacts: ['/abs/path'],
      }),
      false,
    )
    assert.equal(
      Value.Check(BuildSchema, {
        from: 'npm-registry',
        type: 'js',
        coverageArtifacts: ['win\\path'],
      }),
      false,
    )
    assert.equal(
      Value.Check(BuildSchema, {
        from: 'npm-registry',
        type: 'js',
        coverageArtifacts: ['../escape'],
      }),
      false,
    )
    assert.equal(
      Value.Check(BuildSchema, {
        from: 'npm-registry',
        type: 'js',
        coverageArtifacts: ['./dot'],
      }),
      false,
    )
    assert.equal(
      Value.Check(BuildSchema, {
        from: 'npm-registry',
        type: 'js',
        extra: true,
      }),
      false,
    )
  })

  it('validates SecondarySchema', () => {
    assert.equal(
      Value.Check(SecondarySchema, { from: 'npm-registry', type: 'addon' }),
      true,
    )
    assert.equal(
      Value.Check(SecondarySchema, {
        from: 'npm-registry',
        type: 'addon',
        runtime: 'node',
      }),
      false,
    )
  })
})
