import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  ciFixGithubContentsEndpoint,
  ciFixGithubRefEndpoint,
  isValidCiFixGithubDestination,
} from '../../../../../../../.vowen/scripts/ci/fix/task/store/destination.mts'
import type { CiFixGithubStoreConfig } from '../../../../../../../.vowen/scripts/ci/fix/task/store/types.mts'

function makeConfig(
  overrides: Partial<CiFixGithubStoreConfig> = {},
): CiFixGithubStoreConfig {
  return {
    repository: 'octocat/hello-world',
    repositoryId: 42,
    branch: 'vowen-ci-fix-state',
    path: 'ci-fix/snapshot.json',
    controllerAppId: 100,
    controllerInstallationId: 200,
    ...overrides,
  }
}

describe('isValidCiFixGithubDestination', () => {
  it('accepts valid repository, branch, and path configurations', () => {
    assert.equal(isValidCiFixGithubDestination(makeConfig()), true)
    assert.equal(
      isValidCiFixGithubDestination(
        makeConfig({
          repository: `a${'b'.repeat(37)}c/x`,
          branch: 'feat/ci-fix-1',
          path: 'snapshot.json',
        }),
      ),
      true,
    )
  })

  it('rejects invalid repositories', () => {
    const invalidRepos = [
      null as unknown as string,
      '',
      'no-slash',
      '-bad/repo',
      'bad-/repo',
      'owner/-bad',
      'owner/bad-',
      `${'a'.repeat(40)}/repo`,
      'owner/repo/extra',
      'owner/repo.git',
      'owner_1/repo',
    ]
    for (const repository of invalidRepos) {
      assert.equal(
        isValidCiFixGithubDestination(makeConfig({ repository })),
        false,
        `expected repository ${String(repository)} to be rejected`,
      )
    }
  })

  it('rejects invalid branches', () => {
    const invalidBranches = [
      123 as unknown as string,
      '',
      'a'.repeat(201),
      '/leading-slash',
      'trailing-slash/',
      'double//slash',
      'has..dots',
      'has@{reflog',
      'trailing-dot.',
      '.hidden',
      'refs/.hidden',
      'branch.lock',
      'refs/branch.lock',
      'with space',
      'with\ttab',
      'with\x00null',
      'with\x7fdel',
      'tilde~1',
      'caret^1',
      'colon:1',
      'question?1',
      'star*1',
      'bracket[1',
      'backslash\\1',
    ]
    for (const branch of invalidBranches) {
      assert.equal(
        isValidCiFixGithubDestination(makeConfig({ branch })),
        false,
        `expected branch ${JSON.stringify(branch)} to be rejected`,
      )
    }
  })

  it('rejects invalid paths', () => {
    const invalidPaths = [
      undefined as unknown as string,
      '',
      'a'.repeat(501),
      'has\nnewline',
      'has\x00null',
      'has\x7fdel',
      'ci-fix//snapshot.json',
      './snapshot.json',
      'ci-fix/../snapshot.json',
      'ci-fix/',
      '/ci-fix/snapshot.json',
      'ci-fix\\snapshot.json',
      '.',
      '..',
    ]
    for (const value of invalidPaths) {
      assert.equal(
        isValidCiFixGithubDestination(makeConfig({ path: value })),
        false,
        `expected path ${JSON.stringify(value)} to be rejected`,
      )
    }
  })
})

describe('ciFixGithubRefEndpoint', () => {
  it('encodes the branch name in the git ref endpoint', () => {
    assert.equal(
      ciFixGithubRefEndpoint(makeConfig({ branch: 'feat/ci fix' })),
      '/repos/octocat/hello-world/git/ref/heads/feat%2Fci%20fix',
    )
  })
})

describe('ciFixGithubContentsEndpoint', () => {
  it('builds contents endpoints with and without ref', () => {
    assert.equal(
      ciFixGithubContentsEndpoint(
        makeConfig({ path: 'dir name/snap shot.json' }),
      ),
      '/repos/octocat/hello-world/contents/dir%20name/snap%20shot.json',
    )
    assert.equal(
      ciFixGithubContentsEndpoint(makeConfig(), { ref: undefined }),
      '/repos/octocat/hello-world/contents/ci-fix/snapshot.json',
    )
    assert.equal(
      ciFixGithubContentsEndpoint(makeConfig(), { ref: 'feat/ref 1' }),
      '/repos/octocat/hello-world/contents/ci-fix/snapshot.json?ref=feat%2Fref%201',
    )
  })

  it('throws TypeError when the content path is not canonical', () => {
    assert.throws(
      () =>
        ciFixGithubContentsEndpoint(
          makeConfig({ path: 'ci-fix//snapshot.json' }),
        ),
      {
        name: 'TypeError',
        message: 'GitHub content path is not canonical',
      },
    )
  })
})
