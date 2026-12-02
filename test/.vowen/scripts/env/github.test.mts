import assert from 'node:assert/strict'
import test from 'node:test'

import {
  getGhToken,
  getGithubApiUrl,
  getGithubBaseRef,
  getGithubRefName,
  getGithubRefType,
  getGithubRepository,
  getGithubServerUrl,
  getGithubToken,
} from '../../../../.vowen/scripts/env/github.mts'
import { withEnvSync } from '../../../../.vowen/scripts/env/rewire.mts'

test('GitHub env getters read their corresponding environment variables', () => {
  const getters = [
    ['GH_TOKEN', getGhToken, 'gh-token-value'],
    ['GITHUB_API_URL', getGithubApiUrl, 'https://api.github.com'],
    ['GITHUB_BASE_REF', getGithubBaseRef, 'main'],
    ['GITHUB_REF_NAME', getGithubRefName, 'feature/test'],
    ['GITHUB_REF_TYPE', getGithubRefType, 'branch'],
    ['GITHUB_REPOSITORY', getGithubRepository, 'owner/repo'],
    ['GITHUB_SERVER_URL', getGithubServerUrl, 'https://github.com'],
    ['GITHUB_TOKEN', getGithubToken, 'github-token-value'],
  ] as const

  for (const [key, getter, expected] of getters) {
    withEnvSync({ [key]: undefined }, () => {
      assert.equal(getter(), undefined)
    })
    withEnvSync({ [key]: expected }, () => {
      assert.equal(getter(), expected)
    })
  }
})
