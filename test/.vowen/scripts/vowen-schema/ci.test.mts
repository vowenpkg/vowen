import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Value } from '@sinclair/typebox/value'

import {
  ClaudeSchema,
  GithubSchema,
  WorkflowsSchema,
  WorkspaceSchema,
} from '../../../../.vowen/scripts/vowen-schema/ci.mts'

describe('WorkflowsSchema', () => {
  it('accepts empty and valid options and rejects invalid types', () => {
    assert.equal(Value.Check(WorkflowsSchema, {}), true)
    assert.equal(
      Value.Check(WorkflowsSchema, {
        ci: true,
        provenance: false,
        requirePinnedFullSha: true,
      }),
      true,
    )
    assert.equal(Value.Check(WorkflowsSchema, { ci: 'yes' }), false)
  })
})

describe('ClaudeSchema', () => {
  it('accepts empty and valid options and rejects invalid types', () => {
    assert.equal(Value.Check(ClaudeSchema, {}), true)
    assert.equal(
      Value.Check(ClaudeSchema, {
        includeSecurityScanSkill: true,
        includeSharedSkills: true,
        includeUpdatingSkill: false,
      }),
      true,
    )
    assert.equal(Value.Check(ClaudeSchema, { includeSharedSkills: 1 }), false)
  })
})

describe('WorkspaceSchema', () => {
  it('accepts valid workspace settings', () => {
    assert.equal(Value.Check(WorkspaceSchema, {}), true)
    assert.equal(
      Value.Check(WorkspaceSchema, {
        allowBuilds: { esbuild: true, sharp: false },
        blockExoticSubdeps: true,
        catalogDriftIgnore: ['@types/*'],
        minimumReleaseAge: 0,
        minimumReleaseAgeExclude: ['@vowen/*'],
        resolutionMode: 'highest',
        trustPolicy: 'no-downgrade',
      }),
      true,
    )
    assert.equal(
      Value.Check(WorkspaceSchema, {
        resolutionMode: 'lowest-direct',
        trustPolicy: 'match-spec',
      }),
      true,
    )
  })

  it('rejects invalid workspace field values', () => {
    assert.equal(
      Value.Check(WorkspaceSchema, { allowBuilds: { esbuild: 'yes' } }),
      false,
    )
    assert.equal(Value.Check(WorkspaceSchema, { minimumReleaseAge: -1 }), false)
    assert.equal(
      Value.Check(WorkspaceSchema, { minimumReleaseAge: 1.5 }),
      false,
    )
    assert.equal(
      Value.Check(WorkspaceSchema, { resolutionMode: 'auto' }),
      false,
    )
    assert.equal(Value.Check(WorkspaceSchema, { trustPolicy: 'strict' }), false)
  })
})

describe('GithubSchema', () => {
  it('accepts valid GitHub config including ciFix and protectedBranches', () => {
    assert.equal(Value.Check(GithubSchema, {}), true)
    assert.equal(
      Value.Check(GithubSchema, {
        disableGithubActionsSecurity: false,
        doesntTouchCustomers: true,
        apps: ['cursor', 'vowen-security'],
        codeql: true,
        ciFix: {
          mode: 'observe',
          repositoryId: 100,
          controllerAppId: 200,
          controllerInstallationId: 300,
        },
        protectedBranches: ['main', 'release'],
      }),
      true,
    )
  })

  it('rejects invalid ciFix or empty protectedBranches entries', () => {
    assert.equal(
      Value.Check(GithubSchema, {
        ciFix: {
          mode: 'repair',
          repositoryId: 1,
          controllerAppId: 2,
          controllerInstallationId: 3,
        },
      }),
      false,
    )
    assert.equal(
      Value.Check(GithubSchema, {
        ciFix: {
          mode: 'observe',
          repositoryId: 0,
          controllerAppId: 2,
          controllerInstallationId: 3,
        },
      }),
      false,
    )
    assert.equal(
      Value.Check(GithubSchema, {
        ciFix: {
          mode: 'observe',
          repositoryId: 1,
          controllerAppId: 2,
          controllerInstallationId: 3,
          extra: true,
        },
      }),
      false,
    )
    assert.equal(Value.Check(GithubSchema, { protectedBranches: [''] }), false)
  })
})
