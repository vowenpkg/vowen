import assert from 'node:assert/strict'
import test from 'node:test'

import type { TrustedPublisherBinding } from '../../../../../../../.vowen/scripts/registry/npm/settings/trusted-publisher/collection.mts'
import type { TrustedPublisherPermissionBinding } from '../../../../../../../.vowen/scripts/registry/npm/settings/trusted-publisher/permissions-types.mts'
import {
  planTrustedPublisherPermissions,
  sameTrustedPublisherObservation,
  verifiedPermissionDelta,
} from '../../../../../../../.vowen/scripts/registry/npm/settings/trusted-publisher/permissions.mts'

function makeBinding(
  overrides: Partial<TrustedPublisherBinding> = {},
): TrustedPublisherBinding {
  return {
    environmentName: 'npm-publish',
    id: 'cfg-1',
    permissions: ['createStagedPackage', 'createPackage'],
    provider: 'github',
    repository: 'vowenpkg/vowen',
    workflowFilename: 'publish.yml',
    ...overrides,
  }
}

function makeExpected(
  overrides: Partial<TrustedPublisherPermissionBinding> = {},
): TrustedPublisherPermissionBinding {
  return {
    environmentName: 'npm-publish',
    id: 'cfg-1',
    permissions: ['createPackage', 'createStagedPackage'],
    provider: 'github',
    repositoryName: 'vowen',
    repositoryOwner: 'jdalton',
    workflowFilename: 'publish.yml',
    ...overrides,
  }
}

test('planTrustedPublisherPermissions blocks when any inventory binding is incomplete or unsupported', () => {
  const invalidCases: Array<{
    binding: TrustedPublisherBinding
    label: string
  }> = [
    { binding: makeBinding({ id: undefined }), label: 'missing id' },
    {
      binding: makeBinding({ provider: 'gitlab' }),
      label: 'unsupported provider',
    },
    {
      binding: makeBinding({ repository: undefined }),
      label: 'missing repository',
    },
    {
      binding: makeBinding({ workflowFilename: undefined }),
      label: 'missing workflowFilename',
    },
    {
      binding: makeBinding({ environmentName: undefined }),
      label: 'missing environmentName',
    },
    {
      binding: makeBinding({
        permissions: ['createStagedPackage', 'deletePackage'],
      }),
      label: 'unknown permission',
    },
    {
      binding: makeBinding({ unknownClaims: ['ref'] }),
      label: 'unknown claims',
    },
    { binding: makeBinding({ repository: 'noslash' }), label: 'missing slash' },
    { binding: makeBinding({ repository: '/vowen' }), label: 'leading slash' },
    {
      binding: makeBinding({ repository: 'jdalton/' }),
      label: 'trailing slash',
    },
  ]

  for (const { binding, label } of invalidCases) {
    const plan = planTrustedPublisherPermissions({
      bindings: [
        makeBinding({ id: 'cfg-valid', workflowFilename: 'other.yml' }),
        binding,
      ],
      packageName: 'vowen',
    })
    assert.deepEqual(
      plan,
      {
        action: 'blocked',
        packageName: 'vowen',
        reason:
          'registry inventory contains a binding with incomplete or unsupported identity or permissions',
      },
      label,
    )
  }
})

test('planTrustedPublisherPermissions blocks when selection count is not one', () => {
  const emptyPlan = planTrustedPublisherPermissions({
    bindings: [],
    packageName: 'vowen',
  })
  assert.deepEqual(emptyPlan, {
    action: 'blocked',
    packageName: 'vowen',
    reason:
      'registry did not contain exactly one publisher binding; pass --id to select one',
  })

  const multiplePlan = planTrustedPublisherPermissions({
    bindings: [
      makeBinding({ id: 'cfg-1', workflowFilename: 'a.yml' }),
      makeBinding({ id: 'cfg-2', workflowFilename: 'b.yml' }),
    ],
    packageName: 'vowen',
  })
  assert.deepEqual(multiplePlan, {
    action: 'blocked',
    packageName: 'vowen',
    reason:
      'registry did not contain exactly one publisher binding; pass --id to select one',
  })

  const missingIdPlan = planTrustedPublisherPermissions({
    bindings: [makeBinding({ id: 'cfg-1' })],
    configId: 'cfg-missing',
    packageName: 'vowen',
  })
  assert.deepEqual(missingIdPlan, {
    action: 'blocked',
    packageName: 'vowen',
    reason: 'publisher ID did not select exactly one registry binding',
  })
})

test('planTrustedPublisherPermissions blocks if selected binding becomes invalid on second read', () => {
  let idReads = 0
  const unstableBinding: TrustedPublisherBinding = {
    environmentName: '',
    get id() {
      idReads += 1
      return idReads === 1 ? 'cfg-1' : undefined
    },
    permissions: ['createStagedPackage'],
    provider: 'github',
    repository: 'vowenpkg/vowen',
    workflowFilename: 'publish.yml',
  }
  const plan = planTrustedPublisherPermissions({
    bindings: [unstableBinding],
    packageName: 'vowen',
  })
  assert.deepEqual(plan, {
    action: 'blocked',
    packageName: 'vowen',
    reason:
      'selected publisher has missing identity, ID, provider, or supported permissions',
  })
})

test('planTrustedPublisherPermissions blocks duplicate publisher IDs or duplicate identities', () => {
  let idReads = 0
  const shiftingDuplicateIdBinding: TrustedPublisherBinding = {
    environmentName: 'npm-publish',
    get id() {
      idReads += 1
      return idReads <= 3 ? 'cfg-other' : 'cfg-1'
    },
    permissions: ['createStagedPackage', 'createPackage'],
    provider: 'github',
    repository: 'vowenpkg/vowen',
    workflowFilename: 'other.yml',
  }
  const duplicateIdPlan = planTrustedPublisherPermissions({
    bindings: [
      makeBinding({ id: 'cfg-1', workflowFilename: 'a.yml' }),
      shiftingDuplicateIdBinding,
    ],
    configId: 'cfg-1',
    packageName: 'vowen',
  })
  assert.deepEqual(duplicateIdPlan, {
    action: 'blocked',
    packageName: 'vowen',
    reason: 'registry returned duplicate publisher IDs',
  })

  const duplicateIdentityPlan = planTrustedPublisherPermissions({
    bindings: [makeBinding({ id: 'cfg-1' }), makeBinding({ id: 'cfg-2' })],
    configId: 'cfg-1',
    packageName: 'vowen',
  })
  assert.deepEqual(duplicateIdentityPlan, {
    action: 'blocked',
    packageName: 'vowen',
    reason: 'registry returned duplicate publisher identities',
  })
})

test('planTrustedPublisherPermissions returns noop when manageDistTags is already enabled', () => {
  const plan = planTrustedPublisherPermissions({
    bindings: [
      makeBinding({
        environmentName: '',
        permissions: ['manageDistTags', 'createStagedPackage'],
      }),
    ],
    packageName: 'vowen',
  })
  assert.deepEqual(plan, {
    action: 'noop',
    current: {
      environmentName: '',
      id: 'cfg-1',
      permissions: ['createStagedPackage', 'manageDistTags'],
      provider: 'github',
      repositoryName: 'vowen',
      repositoryOwner: 'jdalton',
      workflowFilename: 'publish.yml',
    },
    packageName: 'vowen',
  })
})

test('planTrustedPublisherPermissions plans edit-permissions with sorted desiredPermissions', () => {
  const plan = planTrustedPublisherPermissions({
    bindings: [
      makeBinding({
        id: 'cfg-1',
        permissions: ['createStagedPackage', 'createPackage'],
      }),
      makeBinding({
        id: 'cfg-2',
        permissions: ['createStagedPackage'],
        workflowFilename: 'other.yml',
      }),
    ],
    configId: 'cfg-1',
    packageName: 'vowen',
  })
  assert.deepEqual(plan, {
    action: 'edit-permissions',
    desiredPermissions: [
      'createPackage',
      'createStagedPackage',
      'manageDistTags',
    ],
    input: {
      expected: makeExpected(),
      packageName: 'vowen',
      permissionChanges: { manageDistTags: true },
    },
    packageName: 'vowen',
    previousPermissions: ['createPackage', 'createStagedPackage'],
  })
})

test('sameTrustedPublisherObservation compares normalized binding sets order-independently', () => {
  const first = makeBinding({
    id: undefined,
    permissions: ['createStagedPackage', 'createPackage'],
    unknownClaims: ['b', 'a'],
  })
  const second = makeBinding({
    id: 'cfg-2',
    permissions: ['createPackage'],
  })

  assert.equal(
    sameTrustedPublisherObservation(
      [first, second],
      [
        makeBinding({
          id: 'cfg-2',
          permissions: ['createPackage'],
        }),
        makeBinding({
          id: undefined,
          permissions: ['createPackage', 'createStagedPackage'],
          unknownClaims: ['a', 'b'],
        }),
      ],
    ),
    true,
  )

  assert.equal(
    sameTrustedPublisherObservation(
      [makeBinding({ id: 'cfg-1' })],
      [makeBinding({ id: 'cfg-1', environmentName: 'staging' })],
    ),
    false,
  )
})

test('verifiedPermissionDelta verifies exact single-row permission upgrade and unchanged peers', () => {
  const peerBefore = makeBinding({
    id: 'cfg-peer',
    permissions: ['createStagedPackage'],
    workflowFilename: 'peer.yml',
  })
  const peerAfter = makeBinding({
    id: 'cfg-peer',
    permissions: ['createStagedPackage'],
    workflowFilename: 'peer.yml',
  })
  const targetBefore = makeBinding()
  const targetAfter = makeBinding({
    permissions: ['manageDistTags', 'createStagedPackage', 'createPackage'],
  })
  const expected = makeExpected()

  assert.equal(
    verifiedPermissionDelta({
      after: [peerAfter, targetAfter],
      before: [targetBefore, peerBefore],
      expected,
    }),
    true,
  )

  // Length mismatch
  assert.equal(
    verifiedPermissionDelta({
      after: [targetAfter],
      before: [targetBefore, peerBefore],
      expected,
    }),
    false,
  )

  // Missing or duplicate target ID
  assert.equal(
    verifiedPermissionDelta({
      after: [peerAfter, makeBinding({ id: 'cfg-other' })],
      before: [targetBefore, peerBefore],
      expected,
    }),
    false,
  )
  assert.equal(
    verifiedPermissionDelta({
      after: [targetAfter, targetAfter],
      before: [targetBefore, peerBefore],
      expected,
    }),
    false,
  )

  // Target became invalid binding
  assert.equal(
    verifiedPermissionDelta({
      after: [peerAfter, makeBinding({ permissions: ['unknownPerm'] })],
      before: [targetBefore, peerBefore],
      expected,
    }),
    false,
  )

  // Identity mismatch
  assert.equal(
    verifiedPermissionDelta({
      after: [
        peerAfter,
        makeBinding({
          environmentName: 'other-env',
          permissions: [
            'createPackage',
            'createStagedPackage',
            'manageDistTags',
          ],
        }),
      ],
      before: [targetBefore, peerBefore],
      expected,
    }),
    false,
  )

  // Permissions mismatch (missing manageDistTags)
  assert.equal(
    verifiedPermissionDelta({
      after: [peerAfter, targetBefore],
      before: [targetBefore, peerBefore],
      expected,
    }),
    false,
  )

  // Peer changed unexpectedly
  assert.equal(
    verifiedPermissionDelta({
      after: [
        makeBinding({
          id: 'cfg-peer',
          permissions: ['createStagedPackage', 'manageDistTags'],
          workflowFilename: 'peer.yml',
        }),
        targetAfter,
      ],
      before: [targetBefore, peerBefore],
      expected,
    }),
    false,
  )
})
