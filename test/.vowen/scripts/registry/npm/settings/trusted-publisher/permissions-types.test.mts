import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  TrustedPublisherPermissionBinding,
  TrustedPublisherPermissionResult,
} from '../../../../../../../.vowen/scripts/registry/npm/settings/trusted-publisher/permissions-types.mts'

test('permissions-types module loads cleanly and types cover all union variants', async () => {
  const mod =
    await import('../../../../../../../.vowen/scripts/registry/npm/settings/trusted-publisher/permissions-types.mts')
  assert.deepEqual(Object.keys(mod), [])

  const binding: TrustedPublisherPermissionBinding = {
    environmentName: 'npm-publish',
    id: 'cfg-1',
    permissions: ['createPackage', 'createStagedPackage', 'manageDistTags'],
    provider: 'github',
    repositoryName: 'vowen',
    repositoryOwner: 'jdalton',
    workflowFilename: 'publish.yml',
  }

  const results: TrustedPublisherPermissionResult[] = [
    {
      current: binding,
      mutated: true,
      state: 'verified',
      verified: true,
    },
    {
      mutated: false,
      reason: 'row not found',
      state: 'blocked',
      verified: false,
    },
    {
      mutated: true,
      reason: 'OTP required',
      state: 'challenge',
      verified: false,
    },
    {
      mutated: true,
      reason: 'timed out after save',
      state: 'unknown',
      verified: false,
    },
  ]

  assert.equal(results.length, 4)
  assert.equal(results[0]?.state, 'verified')
  assert.equal(results[1]?.state, 'blocked')
  assert.equal(results[2]?.state, 'challenge')
  assert.equal(results[3]?.state, 'unknown')
})
