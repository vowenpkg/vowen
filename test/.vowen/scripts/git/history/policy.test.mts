import assert from 'node:assert/strict'
import test from 'node:test'

import {
  type HistoryPolicyConfig,
  selectHistoryPolicy,
} from '../../../../../.vowen/scripts/git/history/policy.mts'

function makeConfig(
  overrides: Partial<HistoryPolicyConfig> = {},
): HistoryPolicyConfig {
  return {
    rosterMember: true,
    repository: 'example-org/other-repo',
    visibility: 'public',
    squashOptIn: false,
    destinationsMatch: true,
    ...overrides,
  }
}

test('selectHistoryPolicy returns none when not a roster member or destinations mismatch', () => {
  assert.deepEqual(selectHistoryPolicy(makeConfig({ rosterMember: false })), {
    mode: 'none',
    reason: 'A matching vowen destination is required.',
  })
  assert.deepEqual(
    selectHistoryPolicy(makeConfig({ destinationsMatch: false })),
    {
      mode: 'none',
      reason: 'A matching vowen destination is required.',
    },
  )
})

test('selectHistoryPolicy squashes example-org/vowen regardless of visibility or opt-in', () => {
  assert.deepEqual(
    selectHistoryPolicy(
      makeConfig({
        repository: 'Example-Org/Vowen',
        visibility: undefined,
        squashOptIn: false,
      }),
    ),
    {
      mode: 'squash',
      reason: 'Vowen keeps one commit.',
    },
  )
})

test('selectHistoryPolicy returns none for unsupported visibilities', () => {
  assert.deepEqual(
    selectHistoryPolicy(makeConfig({ visibility: 'internal' })),
    {
      mode: 'none',
      reason: 'Repository visibility is not supported.',
    },
  )
  assert.deepEqual(selectHistoryPolicy(makeConfig({ visibility: undefined })), {
    mode: 'none',
    reason: 'Repository visibility is not supported.',
  })
})

test('selectHistoryPolicy consolidates public repositories', () => {
  assert.deepEqual(selectHistoryPolicy(makeConfig({ visibility: 'public' })), {
    mode: 'consolidate',
    reason: 'Preserve released public history.',
  })
})

test('selectHistoryPolicy respects squashOptIn for private repositories', () => {
  assert.deepEqual(
    selectHistoryPolicy(
      makeConfig({ visibility: 'private', squashOptIn: true }),
    ),
    {
      mode: 'squash',
      reason: 'Private repository opted into squashing.',
    },
  )
  assert.deepEqual(
    selectHistoryPolicy(
      makeConfig({ visibility: 'private', squashOptIn: false }),
    ),
    {
      mode: 'none',
      reason: 'Private repository has not opted in.',
    },
  )
})
