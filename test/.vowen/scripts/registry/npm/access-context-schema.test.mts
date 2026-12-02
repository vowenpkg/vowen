import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Value } from '@sinclair/typebox/value'

import {
  AccessContextSchema,
  AccessFormDataSchema,
  CI_PUBLISHER,
  OIDC_PERMISSION_ACTIONS,
  OidcConnectionSchema,
  ProfileContextSchema,
  ProfilePackageSchema,
  StagedPackagesContextSchema,
  lastPublishedBy,
  normalizePermissionToken,
  profilePackagesAreComplete,
  profilePackagesPageCount,
  profilePackagesPageUrl,
  resolveOidcPermissionAction,
  stagedQueueDepth,
  stagedVersionOf,
  unwrapContext,
} from '../../../../../.vowen/scripts/registry/npm/access-context-schema.mts'

describe('access-context-schema schemas', () => {
  it('validates OidcConnectionSchema with minimal, full, and invalid payloads', () => {
    assert.equal(
      Value.Check(OidcConnectionSchema, {
        config: {
          repository_name: 'vowen',
          repository_owner: 'jdalton',
          workflow: 'publish.yml',
        },
      }),
      true,
    )

    assert.equal(
      Value.Check(OidcConnectionSchema, {
        config: {
          durable_ids: {
            repository_id: '123',
            repository_owner_id: null,
          },
          environment_name: null,
          extraField: true,
          repository_name: 'vowen',
          repository_owner: 'jdalton',
          workflow: 'publish.yml',
        },
        config_id: 'cfg-1',
        created: '2026-01-01T00:00:00Z',
        deleted: null,
        extraRoot: 'ok',
        permissions: ['createStagedPackage'],
        publisher: 'github',
        updated: '2026-01-02T00:00:00Z',
      }),
      true,
    )

    assert.equal(
      Value.Check(OidcConnectionSchema, {
        config: {
          repository_name: 'vowen',
          repository_owner: 'jdalton',
        },
      }),
      false,
    )
  })

  it('validates AccessFormDataSchema and AccessContextSchema', () => {
    assert.equal(Value.Check(AccessFormDataSchema, {}), true)
    assert.equal(
      Value.Check(AccessFormDataSchema, {
        'package-settings': {
          extra: 1,
          private: { value: false },
          publishingAccess: { value: 'tfa-always-required' },
        },
      }),
      true,
    )
    assert.equal(
      Value.Check(AccessFormDataSchema, {
        'package-settings': {
          private: { value: 'no' },
        },
      }),
      false,
    )

    assert.equal(Value.Check(AccessContextSchema, {}), true)
    assert.equal(
      Value.Check(AccessContextSchema, {
        canEditPackage: true,
        extra: 'kept',
        formData: {
          'package-settings': {
            publishingAccess: { value: 'tfa-always-required' },
          },
        },
        oidcConnections: [
          {
            config: {
              repository_name: 'vowen',
              repository_owner: 'jdalton',
              workflow: 'release.yml',
            },
          },
        ],
        oidcPermissionsEnabled: true,
        package: 'vowen',
        stagedPublishingEnabled: true,
      }),
      true,
    )
    assert.equal(
      Value.Check(AccessContextSchema, { canEditPackage: 'yes' }),
      false,
    )
  })

  it('validates StagedPackagesContextSchema', () => {
    assert.equal(Value.Check(StagedPackagesContextSchema, {}), true)
    assert.equal(
      Value.Check(StagedPackagesContextSchema, {
        approveURL: '/settings/staged-packages/approve',
        approvedStageId: 'stage-1',
        failedApproveStageId: 'stage-0',
        listURL: '/settings/staged-packages',
        rejectURL: '/settings/staged-packages/reject',
        stagedPublishingEnabled: true,
        stagedVersions: {
          objects: [{ version: '1.0.0' }],
          total: 1,
        },
      }),
      true,
    )
    assert.equal(
      Value.Check(StagedPackagesContextSchema, {
        stagedVersions: { objects: [], total: '0' },
      }),
      false,
    )
  })

  it('validates ProfilePackageSchema and ProfileContextSchema', () => {
    assert.equal(Value.Check(ProfilePackageSchema, { name: 'vowen' }), true)
    assert.equal(
      Value.Check(ProfilePackageSchema, {
        'dist-tags': { latest: '1.0.0', staged: '1.0.1' },
        freeze_status: null,
        is_high_impact: false,
        lastPublish: {
          maintainer: CI_PUBLISHER,
          time: '2026-01-01T00:00:00Z',
        },
        name: 'vowen',
        private: false,
        publish_requires_tfa: true,
        version: '1.0.0',
      }),
      true,
    )
    assert.equal(Value.Check(ProfilePackageSchema, {}), false)

    assert.equal(Value.Check(ProfileContextSchema, {}), true)
    assert.equal(
      Value.Check(ProfileContextSchema, {
        packages: {
          objects: [{ name: 'vowen' }],
          total: 25,
          urls: { next: null },
        },
        pagination: { page: 0, perPage: 25 },
      }),
      true,
    )
    assert.equal(
      Value.Check(ProfileContextSchema, {
        pagination: { page: '0', perPage: 25 },
      }),
      false,
    )
  })
})

describe('unwrapContext', () => {
  it('returns an empty object for nullish or non-object payloads', () => {
    assert.deepEqual(unwrapContext(null), {})
    assert.deepEqual(unwrapContext(undefined), {})
    assert.deepEqual(unwrapContext('html'), {})
    assert.deepEqual(unwrapContext(42), {})
    assert.deepEqual(unwrapContext(false), {})
  })

  it('unwraps nested context object when present and non-null', () => {
    const inner = { packages: { objects: [], total: 0 } }
    assert.equal(unwrapContext({ context: inner, hash: 'abc' }), inner)
  })

  it('returns payload directly when context is missing, null, or primitive', () => {
    const topLevel = { packages: { objects: [], total: 0 } }
    assert.equal(unwrapContext(topLevel), topLevel)

    const nullContext = { context: null, scope: 'user' }
    assert.equal(unwrapContext(nullContext), nullContext)

    const primitiveContext = { context: 'not-an-object', scope: 'user' }
    assert.equal(unwrapContext(primitiveContext), primitiveContext)
  })
})

describe('profile package pagination and inspection helpers', () => {
  it('builds encoded profilePackagesPageUrl', () => {
    assert.equal(
      profilePackagesPageUrl('jdalton', 0),
      'https://www.npmjs.com/~jdalton?activeTab=packages&page=0',
    )
    assert.equal(
      profilePackagesPageUrl('org/name with space', 4),
      'https://www.npmjs.com/~org%2Fname%20with%20space?activeTab=packages&page=4',
    )
  })

  it('computes profilePackagesPageCount including non-positive perPage', () => {
    assert.equal(profilePackagesPageCount(100, 0), 0)
    assert.equal(profilePackagesPageCount(100, -10), 0)
    assert.equal(profilePackagesPageCount(0, 25), 0)
    assert.equal(profilePackagesPageCount(50, 25), 2)
    assert.equal(profilePackagesPageCount(224, 25), 9)
  })

  it('checks profilePackagesAreComplete against packages.total', () => {
    assert.equal(profilePackagesAreComplete({}), false)
    assert.equal(
      profilePackagesAreComplete({
        packages: {
          objects: [{ name: 'a' }],
          total: 2,
        },
      }),
      false,
    )
    assert.equal(
      profilePackagesAreComplete({
        packages: {
          objects: [{ name: 'a' }, { name: 'b' }],
          total: 2,
        },
      }),
      true,
    )
    assert.equal(
      profilePackagesAreComplete({
        packages: {
          objects: [{ name: 'a' }, { name: 'b' }, { name: 'c' }],
          total: 2,
        },
      }),
      true,
    )
  })

  it('reads lastPublishedBy and stagedVersionOf', () => {
    assert.equal(lastPublishedBy({ name: 'vowen' }), undefined)
    assert.equal(lastPublishedBy({ lastPublish: {}, name: 'vowen' }), undefined)
    assert.equal(
      lastPublishedBy({ lastPublish: { maintainer: '' }, name: 'vowen' }),
      undefined,
    )
    assert.equal(
      lastPublishedBy({
        lastPublish: { maintainer: CI_PUBLISHER },
        name: 'vowen',
      }),
      'GitHub Actions',
    )

    assert.equal(stagedVersionOf({ name: 'vowen' }), undefined)
    assert.equal(
      stagedVersionOf({ 'dist-tags': { latest: '1.0.0' }, name: 'vowen' }),
      undefined,
    )
    assert.equal(
      stagedVersionOf({
        'dist-tags': { latest: '1.0.0', staged: '1.0.1' },
        name: 'vowen',
      }),
      '1.0.1',
    )
  })

  it('reads stagedQueueDepth distinguishing zero from undefined', () => {
    assert.equal(stagedQueueDepth({}), undefined)
    assert.equal(
      stagedQueueDepth({ stagedVersions: { objects: [], total: 0 } }),
      0,
    )
    assert.equal(
      stagedQueueDepth({ stagedVersions: { objects: [{}], total: 3 } }),
      3,
    )
  })
})

describe('OIDC permission normalization and resolution', () => {
  it('normalizes permission tokens to lowercase letters', () => {
    assert.equal(normalizePermissionToken('stage-publish'), 'stagepublish')
    assert.equal(
      normalizePermissionToken('npm stage publish'),
      'npmstagepublish',
    )
    assert.equal(normalizePermissionToken('CREATE_PACKAGE_1'), 'createpackage')
  })

  it('resolves exact OIDC_PERMISSION_ACTIONS keys', () => {
    for (const [token, expected] of Object.entries(OIDC_PERMISSION_ACTIONS)) {
      assert.equal(resolveOidcPermissionAction(token), expected)
    }
  })

  it('resolves normalized variants and returns undefined for unknown tokens', () => {
    assert.equal(
      resolveOidcPermissionAction('stage-publish'),
      'npm stage publish',
    )
    assert.equal(
      resolveOidcPermissionAction('npm stage publish'),
      'npm stage publish',
    )
    assert.equal(
      resolveOidcPermissionAction('stagedPublish'),
      'npm stage publish',
    )
    assert.equal(
      resolveOidcPermissionAction('publish_staged'),
      'npm stage publish',
    )
    assert.equal(resolveOidcPermissionAction('npm-publish'), 'npm publish')
    assert.equal(resolveOidcPermissionAction('npm dist-tag'), 'npm dist-tag')
    assert.equal(resolveOidcPermissionAction('unknownToken13'), undefined)
    assert.equal(resolveOidcPermissionAction(''), undefined)
  })
})
