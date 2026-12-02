import assert from 'node:assert/strict'
import test from 'node:test'

import {
  FULCIO_PUBLIC_GOOD_URL,
  githubEndpoints,
  instanceForVisibility,
  REKOR_PUBLIC_GOOD_URL,
  signingEndpoints,
} from '../../../../.vowen/scripts/attest/endpoints.mts'

test('instanceForVisibility maps only literal public to public-good', () => {
  assert.equal(instanceForVisibility('public'), 'public-good')
  assert.equal(instanceForVisibility('private'), 'github')
  assert.equal(instanceForVisibility('internal'), 'github')
  assert.equal(instanceForVisibility(undefined), 'github')
  assert.equal(instanceForVisibility(''), 'github')
  assert.equal(instanceForVisibility('PUBLIC'), 'github')
})

test('githubEndpoints maps github.com to githubapp.com and preserves enterprise hosts', () => {
  assert.deepEqual(githubEndpoints('https://github.com'), {
    fulcioURL: 'https://fulcio.githubapp.com',
    tsaServerURL: 'https://timestamp.githubapp.com',
  })

  assert.deepEqual(githubEndpoints('https://ghe.example.com/some/path'), {
    fulcioURL: 'https://fulcio.ghe.example.com',
    tsaServerURL: 'https://timestamp.ghe.example.com',
  })
})

test('githubEndpoints throws on unusable serverUrl', () => {
  assert.throws(() => githubEndpoints('not-a-url'), {
    message: /Unusable server URL "not-a-url"/,
  })
  assert.throws(() => githubEndpoints(''), {
    message: /Unusable server URL ""/,
  })
})

test('signingEndpoints selects public-good vs github endpoints by visibility', () => {
  assert.deepEqual(signingEndpoints('public', 'https://github.com'), {
    fulcioURL: FULCIO_PUBLIC_GOOD_URL,
    rekorURL: REKOR_PUBLIC_GOOD_URL,
  })

  assert.deepEqual(signingEndpoints('private', 'https://github.com'), {
    fulcioURL: 'https://fulcio.githubapp.com',
    tsaServerURL: 'https://timestamp.githubapp.com',
  })

  assert.deepEqual(signingEndpoints(undefined, 'https://ghe.internal'), {
    fulcioURL: 'https://fulcio.ghe.internal',
    tsaServerURL: 'https://timestamp.ghe.internal',
  })
})
