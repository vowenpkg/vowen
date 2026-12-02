import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isReleaseTagCreationOnly,
  parsePushRefUpdates,
  releaseTagMutationError,
} from '../../../../../../../template/base/universal/.git-hooks/_shared/push/release-tag-push.mts'

const ZERO_SHA = '0000000000000000000000000000000000000000'
const SHA_A = '1111111111111111111111111111111111111111'
const SHA_B = '2222222222222222222222222222222222222222'

test('parsePushRefUpdates parses valid ref lines and skips incomplete lines', () => {
  const updates = parsePushRefUpdates([
    '',
    '   ',
    'refs/heads/main only-two',
    `  refs/heads/main   ${SHA_A}   refs/heads/main   ${SHA_B}  `,
    `refs/tags/v1.0.0 ${SHA_A} refs/tags/v1.0.0 ${ZERO_SHA}`,
  ])
  assert.deepEqual(updates, [
    {
      localRef: 'refs/heads/main',
      localSha: SHA_A,
      remoteRef: 'refs/heads/main',
      remoteSha: SHA_B,
    },
    {
      localRef: 'refs/tags/v1.0.0',
      localSha: SHA_A,
      remoteRef: 'refs/tags/v1.0.0',
      remoteSha: ZERO_SHA,
    },
  ])
})

test('releaseTagMutationError blocks deleting or moving release tags and allows safe updates', () => {
  assert.equal(
    releaseTagMutationError([
      {
        localRef: 'refs/heads/main',
        localSha: ZERO_SHA,
        remoteRef: 'refs/heads/main',
        remoteSha: SHA_A,
      },
      {
        localRef: '(delete)',
        localSha: ZERO_SHA,
        remoteRef: 'refs/tags/backup-tag',
        remoteSha: SHA_A,
      },
      {
        localRef: 'refs/tags/v1.0.0',
        localSha: SHA_A,
        remoteRef: 'refs/tags/v1.0.0',
        remoteSha: ZERO_SHA,
      },
      {
        localRef: 'refs/tags/1.0.1',
        localSha: SHA_A,
        remoteRef: 'refs/tags/1.0.1',
        remoteSha: SHA_A,
      },
    ]),
    undefined,
  )

  assert.equal(
    releaseTagMutationError([
      {
        localRef: '(delete)',
        localSha: ZERO_SHA,
        remoteRef: 'refs/tags/v1.2.3',
        remoteSha: SHA_A,
      },
    ]),
    'Release tag v1.2.3 cannot be deleted.',
  )

  assert.equal(
    releaseTagMutationError([
      {
        localRef: 'refs/tags/1.2.3',
        localSha: SHA_B,
        remoteRef: 'refs/tags/1.2.3',
        remoteSha: SHA_A,
      },
    ]),
    'Release tag 1.2.3 cannot be moved.',
  )
})

test('isReleaseTagCreationOnly detects pure release tag creation pushes', () => {
  assert.equal(isReleaseTagCreationOnly([]), false)

  assert.equal(
    isReleaseTagCreationOnly([
      {
        localRef: 'refs/tags/v1.0.0',
        localSha: SHA_A,
        remoteRef: 'refs/tags/v1.0.0',
        remoteSha: ZERO_SHA,
      },
      {
        localRef: 'refs/tags/1.0.1',
        localSha: SHA_B,
        remoteRef: 'refs/tags/1.0.1',
        remoteSha: ZERO_SHA,
      },
    ]),
    true,
  )

  assert.equal(
    isReleaseTagCreationOnly([
      {
        localRef: 'refs/tags/v1.0.0',
        localSha: SHA_A,
        remoteRef: 'refs/tags/v1.0.0',
        remoteSha: ZERO_SHA,
      },
      {
        localRef: 'refs/heads/main',
        localSha: SHA_B,
        remoteRef: 'refs/heads/main',
        remoteSha: ZERO_SHA,
      },
    ]),
    false,
  )

  assert.equal(
    isReleaseTagCreationOnly([
      {
        localRef: 'refs/tags/backup',
        localSha: SHA_A,
        remoteRef: 'refs/tags/backup',
        remoteSha: ZERO_SHA,
      },
    ]),
    false,
  )

  assert.equal(
    isReleaseTagCreationOnly([
      {
        localRef: '(delete)',
        localSha: ZERO_SHA,
        remoteRef: 'refs/tags/v1.0.0',
        remoteSha: SHA_A,
      },
    ]),
    false,
  )

  assert.equal(
    isReleaseTagCreationOnly([
      {
        localRef: 'refs/tags/v1.0.0',
        localSha: SHA_B,
        remoteRef: 'refs/tags/v1.0.0',
        remoteSha: SHA_A,
      },
    ]),
    false,
  )
})
