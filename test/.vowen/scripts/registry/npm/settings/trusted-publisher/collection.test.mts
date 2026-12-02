import assert from 'node:assert/strict'
import test from 'node:test'

import {
  parseTrustedPublisherBindings,
  supersededTrustedPublisherBindings,
  trustedPublisherBindingMatches,
  trustedPublisherIdentityMatches,
} from '../../../../../../../.vowen/scripts/registry/npm/settings/trusted-publisher/collection.mts'
import type {
  TrustedPublisherBinding,
  TrustedPublisherTarget,
} from '../../../../../../../.vowen/scripts/registry/npm/settings/trusted-publisher/collection.mts'

function makeTarget(
  overrides: Partial<TrustedPublisherTarget> = {},
): TrustedPublisherTarget {
  return {
    allowManageDistTags: true,
    allowNpmPublish: false,
    environmentName: 'publish-npm',
    repositoryName: 'repo',
    repositoryOwner: 'example-org',
    workflowFilename: 'publish-npm.yml',
    ...overrides,
  }
}

function makeBinding(
  overrides: Partial<TrustedPublisherBinding> = {},
): TrustedPublisherBinding {
  return {
    environmentName: 'publish-npm',
    id: 'pub-1',
    permissions: ['createStagedPackage', 'manageDistTags'],
    provider: 'github',
    repository: 'example-org/repo',
    workflowFilename: 'publish-npm.yml',
    ...overrides,
  }
}

test('parseTrustedPublisherBindings parses JSON array and single object payloads', () => {
  const fromArray = parseTrustedPublisherBindings(
    'spinner prefix\n' +
      JSON.stringify([
        {
          claims: {
            environment: 'publish-npm',
            extraClaim: 'x',
            repository: 'example-org/repo',
            workflow_ref: {
              extraRef: 1,
              file: 'publish-npm.yml',
            },
          },
          id: 'pub-1',
          permissions: ['createStagedPackage', 'manageDistTags'],
          type: 'github',
        },
        {
          environment: 'fallback-env',
          file: 'fallback.yml',
          id: 'pub-2',
          permissions: [],
          repository: 'example-org/other',
          type: 'github',
        },
      ]),
  )
  assert.deepEqual(fromArray, [
    {
      environmentName: 'publish-npm',
      id: 'pub-1',
      permissions: ['createStagedPackage', 'manageDistTags'],
      provider: 'github',
      repository: 'example-org/repo',
      unknownClaims: ['extraClaim', 'workflow_ref.extraRef'],
      workflowFilename: 'publish-npm.yml',
    },
    {
      environmentName: 'fallback-env',
      id: 'pub-2',
      permissions: [],
      provider: 'github',
      repository: 'example-org/other',
      workflowFilename: 'fallback.yml',
    },
  ])

  const fromSingleObject = parseTrustedPublisherBindings(
    JSON.stringify({
      claims: {
        environment: 123,
        repository: null,
        workflow_ref: {},
      },
      environment: 'env-from-row',
      file: 'row.yml',
      id: 'pub-3',
      permissions: ['createPackage'],
      repository: 'example-org/single',
      type: 'github',
    }),
  )
  assert.deepEqual(fromSingleObject, [
    {
      environmentName: 'env-from-row',
      id: 'pub-3',
      permissions: ['createPackage'],
      provider: 'github',
      repository: 'example-org/single',
      unknownClaims: ['environment', 'repository', 'workflow_ref.file'],
      workflowFilename: 'row.yml',
    },
  ])
})

test('parseTrustedPublisherBindings rejects malformed JSON rows, claims, and permissions', () => {
  assert.throws(() => parseTrustedPublisherBindings('[null]'), /malformed row/)
  assert.throws(
    () =>
      parseTrustedPublisherBindings(
        JSON.stringify([{ claims: 'bad', permissions: [] }]),
      ),
    /claims are invalid/,
  )
  assert.throws(
    () =>
      parseTrustedPublisherBindings(
        JSON.stringify([{ claims: { workflow_ref: [] }, permissions: [] }]),
      ),
    /workflow claim is invalid/,
  )
  assert.throws(
    () =>
      parseTrustedPublisherBindings(
        JSON.stringify([{ permissions: 'createPackage' }]),
      ),
    /permissions are invalid/,
  )
  assert.throws(
    () =>
      parseTrustedPublisherBindings(
        JSON.stringify([{ permissions: ['createPackage', 42] }]),
      ),
    /permissions are invalid/,
  )
})

test('parseTrustedPublisherBindings parses human-readable output and rejects invalid permissions', () => {
  const output = [
    '\u001B[32m⠋\u001B[0m\rFetching trusted publishers...',
    'unrelated line',
    'type: github',
    'id: pub-1',
    'repository: example-org/repo',
    'file: publish-npm.yml',
    'environment: publish-npm',
    'permissions: npm stage publish, npm publish, npm dist-tag',
    '',
    'type: github',
    'id: pub-2',
    'repository: example-org/other',
    'file: legacy.yml',
    'permissions: manageDistTags',
    'type: github',
    'permissions:   ',
  ].join('\n')

  assert.deepEqual(parseTrustedPublisherBindings(output), [
    {
      environmentName: 'publish-npm',
      id: 'pub-1',
      permissions: ['createStagedPackage', 'createPackage', 'manageDistTags'],
      provider: 'github',
      repository: 'example-org/repo',
      workflowFilename: 'publish-npm.yml',
    },
    {
      environmentName: undefined,
      id: 'pub-2',
      permissions: ['manageDistTags'],
      provider: 'github',
      repository: 'example-org/other',
      workflowFilename: 'legacy.yml',
    },
    {
      environmentName: undefined,
      id: undefined,
      permissions: [],
      provider: 'github',
      repository: undefined,
      workflowFilename: undefined,
    },
  ])

  // Invalid JSON falls back to human parser, which handles empty output and leading non-type keys.
  assert.deepEqual(parseTrustedPublisherBindings('{not-json'), [])

  assert.throws(
    () => parseTrustedPublisherBindings('type: github\nid: pub-3'),
    /missing or unknown permission/,
  )
  assert.throws(
    () => parseTrustedPublisherBindings('id: pub-4\npermissions: unknownGrant'),
    /missing or unknown permission/,
  )
})

test('trustedPublisherBindingMatches and trustedPublisherIdentityMatches check identity and permissions', () => {
  const target = makeTarget()
  const exact = makeBinding()
  assert.equal(trustedPublisherIdentityMatches(exact, target), true)
  assert.equal(trustedPublisherBindingMatches(exact, target), true)

  assert.equal(
    trustedPublisherIdentityMatches(
      makeBinding({ provider: 'gitlab' }),
      target,
    ),
    false,
  )
  assert.equal(
    trustedPublisherIdentityMatches(
      makeBinding({ environmentName: 'other' }),
      target,
    ),
    false,
  )

  assert.equal(
    trustedPublisherBindingMatches(
      makeBinding({ permissions: ['createStagedPackage'] }),
      target,
    ),
    false,
  )
  assert.equal(
    trustedPublisherBindingMatches(
      makeBinding({
        permissions: ['createStagedPackage', 'createPackage', 'manageDistTags'],
      }),
      target,
    ),
    false,
  )
  assert.equal(
    trustedPublisherBindingMatches(
      makeBinding({
        permissions: ['createStagedPackage', 'manageDistTags', 'extraPerm'],
      }),
      target,
    ),
    false,
  )
  assert.equal(
    trustedPublisherBindingMatches(
      makeBinding({ permissions: ['manageDistTags'] }),
      target,
    ),
    false,
  )
})

test('supersededTrustedPublisherBindings selects only legacy and mismatched same-workflow bindings', () => {
  const target = makeTarget()
  const legacyFilenames = [
    'npm-publish.yml',
    'npm-publish-napi.yml',
    '_local-not-for-reuse-provenance.yml',
  ]

  const currentMatch = makeBinding({ id: 'current' })
  const sameWorkflowWrongEnv = makeBinding({
    environmentName: 'npm-publish',
    id: 'wrong-env',
  })
  const legacyNpmPublish = makeBinding({
    environmentName: 'npm-publish',
    id: 'legacy-npm-publish',
    workflowFilename: 'npm-publish.yml',
  })
  const legacyUnmappedCustom = makeBinding({
    environmentName: undefined,
    id: 'legacy-custom',
    workflowFilename: '_local-not-for-reuse-provenance.yml',
  })
  const legacyNapiForOtherTarget = makeBinding({
    id: 'legacy-napi',
    workflowFilename: 'npm-publish-napi.yml',
  })
  const unrelatedWorkflow = makeBinding({
    id: 'unrelated-wf',
    workflowFilename: 'other.yml',
  })
  const wrongProvider = makeBinding({
    id: 'gitlab',
    provider: 'gitlab',
    workflowFilename: 'npm-publish.yml',
  })
  const wrongRepo = makeBinding({
    id: 'other-repo',
    repository: 'example-org/other',
    workflowFilename: 'npm-publish.yml',
  })
  const missingWorkflow = makeBinding({
    id: 'no-wf',
    workflowFilename: undefined,
  })

  const superseded = supersededTrustedPublisherBindings(
    [
      currentMatch,
      sameWorkflowWrongEnv,
      legacyNpmPublish,
      legacyUnmappedCustom,
      legacyNapiForOtherTarget,
      unrelatedWorkflow,
      wrongProvider,
      wrongRepo,
      missingWorkflow,
    ],
    target,
    legacyFilenames,
  )
  assert.deepEqual(
    superseded.map(binding => binding.id),
    ['wrong-env', 'legacy-npm-publish', 'legacy-custom'],
  )

  const addonsTarget = makeTarget({
    workflowFilename: 'publish-npm-addons.yml',
  })
  assert.deepEqual(
    supersededTrustedPublisherBindings(
      [legacyNapiForOtherTarget],
      addonsTarget,
      legacyFilenames,
    ).map(binding => binding.id),
    ['legacy-napi'],
  )
})
