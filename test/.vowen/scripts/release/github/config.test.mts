import assert from 'node:assert/strict'
import test from 'node:test'

import {
  githubReleaseAssetWorkflow,
  githubReleaseEnabled,
} from '../../../../../.vowen/scripts/release/github/config.mts'

test('githubReleaseEnabled defaults to true unless release.github is strictly false', () => {
  assert.equal(githubReleaseEnabled(undefined), true)
  assert.equal(githubReleaseEnabled(null), true)
  assert.equal(githubReleaseEnabled({}), true)
  assert.equal(githubReleaseEnabled({ release: undefined }), true)
  assert.equal(githubReleaseEnabled({ release: null }), true)
  assert.equal(githubReleaseEnabled({ release: {} }), true)
  assert.equal(githubReleaseEnabled({ release: { github: true } }), true)
  assert.equal(githubReleaseEnabled({ release: { github: 'false' } }), true)
  assert.equal(githubReleaseEnabled({ release: { github: 0 } }), true)
  assert.equal(githubReleaseEnabled({ release: { github: false } }), false)
})

test('githubReleaseAssetWorkflow returns undefined when release or field is absent', () => {
  assert.equal(githubReleaseAssetWorkflow(undefined), undefined)
  assert.equal(githubReleaseAssetWorkflow({}), undefined)
  assert.equal(githubReleaseAssetWorkflow({ release: null }), undefined)
  assert.equal(githubReleaseAssetWorkflow({ release: 'invalid' }), undefined)
  assert.equal(githubReleaseAssetWorkflow({ release: [] }), undefined)
  assert.equal(githubReleaseAssetWorkflow({ release: {} }), undefined)
})

test('githubReleaseAssetWorkflow accepts canonical lowercase workflow basenames', () => {
  assert.equal(
    githubReleaseAssetWorkflow({
      release: { githubAssetWorkflow: 'release-assets.yml' },
    }),
    'release-assets.yml',
  )
  assert.equal(
    githubReleaseAssetWorkflow({
      release: { githubAssetWorkflow: '0_build.v1.yaml' },
    }),
    '0_build.v1.yaml',
  )
  const maxValid = `${'a'.repeat(124)}.yml`
  assert.equal(maxValid.length, 128)
  assert.equal(
    githubReleaseAssetWorkflow({
      release: { githubAssetWorkflow: maxValid },
    }),
    maxValid,
  )
})

test('githubReleaseAssetWorkflow rejects noncanonical or oversized workflow names', () => {
  const invalidValues: unknown[] = [
    undefined,
    null,
    123,
    '',
    '.hidden.yml',
    '-leading.yml',
    'dir/release.yml',
    'Release.yml',
    'release.json',
    `${'a'.repeat(125)}.yml`,
  ]
  for (const githubAssetWorkflow of invalidValues) {
    assert.throws(
      () =>
        githubReleaseAssetWorkflow({
          release: { githubAssetWorkflow },
        }),
      /Invalid GitHub release asset workflow\./u,
    )
  }
})
