import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildRemoteCiLsRemoteArgs,
  parseRemoteCiGitHubPushUrl,
  resolveRemoteCiTarget,
} from '../../../../../.vowen/scripts/ci/gates/remote-target.mts'

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)

test('buildRemoteCiLsRemoteArgs returns ls-remote head ref args', () => {
  assert.deepEqual(
    buildRemoteCiLsRemoteArgs('https://github.com/octo/repo.git', 'main'),
    [
      'ls-remote',
      '--heads',
      'https://github.com/octo/repo.git',
      'refs/heads/main',
    ],
  )
})

test('parseRemoteCiGitHubPushUrl parses valid SCP, HTTPS, and SSH URLs', () => {
  assert.equal(
    parseRemoteCiGitHubPushUrl('git@github.com:octo-org/my_repo.git'),
    'octo-org/my_repo',
  )
  assert.equal(
    parseRemoteCiGitHubPushUrl('git@github.com:octo.org/my-repo/'),
    'octo.org/my-repo',
  )
  assert.equal(
    parseRemoteCiGitHubPushUrl('https://github.com/octo/repo.git'),
    'octo/repo',
  )
  assert.equal(
    parseRemoteCiGitHubPushUrl('https://github.com/octo/repo'),
    'octo/repo',
  )
  assert.equal(
    parseRemoteCiGitHubPushUrl('ssh://git@github.com/octo/repo.git'),
    'octo/repo',
  )
})

test('parseRemoteCiGitHubPushUrl rejects non-GitHub, malformed, and invalid-transport URLs', () => {
  assert.equal(parseRemoteCiGitHubPushUrl('not a url'), undefined)
  assert.equal(
    parseRemoteCiGitHubPushUrl('git@github.com:only-owner'),
    undefined,
  )
  assert.equal(
    parseRemoteCiGitHubPushUrl('git@github.com:octo/repo/extra'),
    undefined,
  )
  assert.equal(
    parseRemoteCiGitHubPushUrl('git@github.com:bad_owner/repo'),
    undefined,
  )
  assert.equal(
    parseRemoteCiGitHubPushUrl('git@github.com:octo/bad$repo'),
    undefined,
  )
  assert.equal(
    parseRemoteCiGitHubPushUrl('https://gitlab.com/octo/repo.git'),
    undefined,
  )
  assert.equal(
    parseRemoteCiGitHubPushUrl('https://user:pass@github.com/octo/repo.git'),
    undefined,
  )
  assert.equal(
    parseRemoteCiGitHubPushUrl('https://user@github.com/octo/repo.git'),
    undefined,
  )
  assert.equal(
    parseRemoteCiGitHubPushUrl('https://github.com/octo/repo.git?foo=1'),
    undefined,
  )
  assert.equal(
    parseRemoteCiGitHubPushUrl('https://github.com/octo/repo.git#frag'),
    undefined,
  )
  assert.equal(
    parseRemoteCiGitHubPushUrl('http://github.com/octo/repo.git'),
    undefined,
  )
  assert.equal(
    parseRemoteCiGitHubPushUrl('ssh://other@github.com/octo/repo.git'),
    undefined,
  )
})

test('resolveRemoteCiTarget returns verified target across valid lineage states', () => {
  const clean = resolveRemoteCiTarget({
    currentBranch: 'main',
    localSha: SHA_A,
    pending: undefined,
    remoteSha: SHA_A,
  })
  assert.equal(Object.getPrototypeOf(clean), null)
  assert.deepEqual(
    { ...clean },
    {
      branch: 'main',
      revision: SHA_A,
    },
  )

  const matchingPending = resolveRemoteCiTarget({
    currentBranch: 'feat',
    localSha: SHA_A,
    pending: { branch: 'feat', sha: SHA_A },
    remoteSha: SHA_A,
    requestedBranch: 'feat',
  })
  assert.deepEqual(
    { ...matchingPending },
    {
      branch: 'feat',
      pendingSha: SHA_A,
      revision: SHA_A,
    },
  )

  const differentPendingBranch = resolveRemoteCiTarget({
    currentBranch: 'main',
    localSha: SHA_A,
    pending: { branch: 'other', sha: SHA_B },
    remoteSha: SHA_A,
  })
  assert.deepEqual(
    { ...differentPendingBranch },
    {
      branch: 'main',
      revision: SHA_A,
    },
  )

  const ancestorPending = resolveRemoteCiTarget({
    currentBranch: 'main',
    localSha: SHA_B,
    pending: { branch: 'main', sha: SHA_A },
    pendingIsAncestor: true,
    remoteSha: SHA_B,
  })
  assert.deepEqual(
    { ...ancestorPending },
    {
      branch: 'main',
      pendingSha: SHA_A,
      revision: SHA_B,
    },
  )

  const replacedHistory = resolveRemoteCiTarget({
    currentBranch: 'main',
    localSha: SHA_B,
    pending: {
      branch: 'main',
      sha: SHA_A,
      delivery: 'delivered',
      protectionsRestored: true,
    },
    pendingIsAncestor: false,
    remoteSha: SHA_B,
  })
  assert.deepEqual(
    { ...replacedHistory },
    {
      branch: 'main',
      pendingSha: SHA_A,
      revision: SHA_B,
    },
  )
})

test('resolveRemoteCiTarget throws when branch, SHA, or pending lineage is invalid', () => {
  const cases = [
    {
      currentBranch: '',
      localSha: SHA_A,
      pending: undefined,
      remoteSha: SHA_A,
    },
    {
      currentBranch: 'main',
      localSha: SHA_A,
      pending: undefined,
      remoteSha: SHA_A,
      requestedBranch: 'other',
    },
    {
      currentBranch: 'main',
      localSha: 'not-a-sha',
      pending: undefined,
      remoteSha: SHA_A,
    },
    {
      currentBranch: 'main',
      localSha: SHA_A,
      pending: undefined,
      remoteSha: 'not-a-sha',
    },
    {
      currentBranch: 'main',
      localSha: SHA_A,
      pending: undefined,
      remoteSha: SHA_B,
    },
    {
      currentBranch: 'main',
      localSha: SHA_B,
      pending: { branch: 'main', sha: SHA_A },
      pendingIsAncestor: false,
      remoteSha: SHA_B,
    },
    {
      currentBranch: 'main',
      localSha: SHA_B,
      pending: {
        branch: 'main',
        sha: SHA_A,
        delivery: 'pending',
        protectionsRestored: true,
      },
      pendingIsAncestor: false,
      remoteSha: SHA_B,
    },
    {
      currentBranch: 'main',
      localSha: SHA_B,
      pending: {
        branch: 'main',
        sha: SHA_A,
        delivery: 'delivered',
        protectionsRestored: false,
      },
      pendingIsAncestor: false,
      remoteSha: SHA_B,
    },
  ]

  for (const facts of cases) {
    assert.throws(
      () => resolveRemoteCiTarget(facts),
      /CI gates blocked\. Where: remote revision proof/,
    )
  }
})
