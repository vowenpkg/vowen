import assert from 'node:assert/strict'
import test from 'node:test'
import {
  hasReleaseFreshnessSignal,
  resolveReviewedReleasePin,
  reviewedBranchPin,
  reviewedReleaseTag,
} from '../../../.vowen/scripts/vendor-actions.mts'

test('port references use the one revision recorded as reviewed', () => {
  assert.deepEqual(
    reviewedBranchPin('actions/toolkit', {
      cache: [
        {
          upstream: 'actions/toolkit',
          portedAt: 'main',
          portedSha: 'a'.repeat(40),
        },
      ],
      artifact: [
        {
          upstream: 'actions/toolkit',
          portedAt: 'main',
          portedSha: 'a'.repeat(40),
        },
      ],
    }),
    { branch: 'main', sha: 'a'.repeat(40) },
  )
})

test('conflicting port revisions do not produce a reference pin', () => {
  assert.equal(
    reviewedBranchPin('actions/toolkit', {
      cache: [
        {
          upstream: 'actions/toolkit',
          portedAt: 'main',
          portedSha: 'a'.repeat(40),
        },
      ],
      artifact: [
        {
          upstream: 'actions/toolkit',
          portedAt: 'main',
          portedSha: 'b'.repeat(40),
        },
      ],
    }),
    undefined,
  )
})

test('release ports provision the exact reviewed tag before any upgrade', () => {
  const map = {
    first: [{ upstream: 'actions/checkout', portedAt: 'v7.0.1' }],
    second: [{ upstream: 'actions/checkout', portedAt: 'v7.0.1' }],
  }
  assert.equal(reviewedReleaseTag('actions/checkout', map), 'v7.0.1')
  assert.equal(
    reviewedReleaseTag('actions/checkout', {
      first: [{ upstream: 'actions/checkout', portedAt: 'v7.0.1' }],
      second: [{ upstream: 'actions/checkout', portedAt: 'v8.0.0' }],
    }),
    undefined,
  )
})

test('reviewed release resolver handles lightweight and annotated tags', () => {
  const requests: string[] = []
  const pin = resolveReviewedReleasePin(
    'actions/checkout',
    (endpoint, jq) => {
      requests.push(`${endpoint} ${jq}`)
      if (jq === '.object.type') {
        return 'tag'
      }
      if (endpoint.includes('/git/tags/')) {
        return 'commit-sha'
      }
      if (jq === '.object.sha') {
        return 'annotated-sha'
      }
      throw new Error(`Unexpected API request: ${endpoint} ${jq}`)
    },
    { checkout: [{ upstream: 'actions/checkout', portedAt: 'v7.0.1' }] },
  )
  assert.deepEqual(pin, {
    slug: 'actions/checkout',
    sha: 'commit-sha',
    tag: 'v7.0.1',
  })
  assert.deepEqual(requests, [
    'repos/actions/checkout/git/ref/tags/v7.0.1 .object.type',
    'repos/actions/checkout/git/ref/tags/v7.0.1 .object.sha',
    'repos/actions/checkout/git/tags/annotated-sha .object.sha',
  ])
})

test('branch-pinned ports do not use release-tag freshness checks', () => {
  assert.equal(hasReleaseFreshnessSignal('actions/toolkit'), false)
  assert.equal(hasReleaseFreshnessSignal('dtolnay/rust-toolchain'), false)
  assert.equal(hasReleaseFreshnessSignal('actions/checkout'), true)
})
