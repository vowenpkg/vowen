import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { resolveCandidateBranch } from '../../../../../.vowen/scripts/check/commits-have-no-ai-attribution/candidate-scope.mts'

import type { GitRunner } from '../../../../../.vowen/scripts/check/commits-have-no-ai-attribution/commit-history.mts'

function createMockGit(
  responses: Record<string, { ok: boolean; stdout: string }>,
): { git: GitRunner; calls: string[][] } {
  const calls: string[][] = []
  const git: GitRunner = async args => {
    calls.push([...args])
    const key = args.join(' ')
    return responses[key] ?? { ok: false, stdout: '' }
  }
  return { calls, git }
}

describe('resolveCandidateBranch', () => {
  it('returns the local branch name when HEAD is on refs/heads/*', async () => {
    const { calls, git } = createMockGit({
      'symbolic-ref --quiet HEAD': {
        ok: true,
        stdout: 'refs/heads/feat/clean-branch\n',
      },
    })

    const branch = await resolveCandidateBranch(git)
    assert.equal(branch, 'feat/clean-branch')
    assert.equal(calls.length, 1)
  })

  it('returns undefined when symbolic HEAD is not under refs/heads/', async () => {
    const { git } = createMockGit({
      'symbolic-ref --quiet HEAD': {
        ok: true,
        stdout: 'refs/remotes/origin/main\n',
      },
    })

    const branch = await resolveCandidateBranch(git, {
      githubActions: 'true',
      githubEventName: 'pull_request',
      githubHeadRef: 'feat/ignored',
    })
    assert.equal(branch, undefined)
  })

  it('returns undefined on detached HEAD outside GitHub Actions', async () => {
    const { git } = createMockGit({
      'symbolic-ref --quiet HEAD': { ok: false, stdout: '' },
    })

    assert.equal(await resolveCandidateBranch(git), undefined)
    assert.equal(
      await resolveCandidateBranch(git, {
        githubActions: 'false',
        githubEventName: 'pull_request',
        githubHeadRef: 'feat/ignored',
      }),
      undefined,
    )
  })

  it('uses GITHUB_HEAD_REF for pull_request and pull_request_target when valid', async () => {
    const { git } = createMockGit({
      'check-ref-format refs/heads/feat/pr-branch': { ok: true, stdout: '' },
      'check-ref-format refs/heads/fix/target-branch': { ok: true, stdout: '' },
      'symbolic-ref --quiet HEAD': { ok: true, stdout: '   \n' },
    })

    assert.equal(
      await resolveCandidateBranch(git, {
        githubActions: 'true',
        githubEventName: 'pull_request',
        githubHeadRef: 'feat/pr-branch',
      }),
      'feat/pr-branch',
    )
    assert.equal(
      await resolveCandidateBranch(git, {
        githubActions: 'true',
        githubEventName: 'pull_request_target',
        githubHeadRef: 'fix/target-branch',
      }),
      'fix/target-branch',
    )
  })

  it('uses GITHUB_REF for push events under refs/heads/ only', async () => {
    const { git } = createMockGit({
      'check-ref-format refs/heads/main': { ok: true, stdout: '' },
      'symbolic-ref --quiet HEAD': { ok: false, stdout: '' },
    })

    assert.equal(
      await resolveCandidateBranch(git, {
        githubActions: 'true',
        githubEventName: 'push',
        githubRef: 'refs/heads/main',
      }),
      'main',
    )
    assert.equal(
      await resolveCandidateBranch(git, {
        githubActions: 'true',
        githubEventName: 'push',
        githubRef: 'refs/tags/v1.0.0',
      }),
      undefined,
    )
    assert.equal(
      await resolveCandidateBranch(git, {
        githubActions: 'true',
        githubEventName: 'push',
      }),
      undefined,
    )
    assert.equal(
      await resolveCandidateBranch(git, {
        githubActions: 'true',
        githubEventName: 'workflow_dispatch',
        githubRef: 'refs/heads/main',
      }),
      undefined,
    )
  })

  it('rejects empty, flag-like, reflog-like, or invalid candidate branch names', async () => {
    const { calls, git } = createMockGit({
      'check-ref-format refs/heads/bad..name': { ok: false, stdout: '' },
      'symbolic-ref --quiet HEAD': { ok: false, stdout: '' },
    })

    assert.equal(
      await resolveCandidateBranch(git, {
        githubActions: 'true',
        githubEventName: 'pull_request',
        githubHeadRef: '',
      }),
      undefined,
    )
    assert.equal(
      await resolveCandidateBranch(git, {
        githubActions: 'true',
        githubEventName: 'pull_request',
        githubHeadRef: '-flag',
      }),
      undefined,
    )
    assert.equal(
      await resolveCandidateBranch(git, {
        githubActions: 'true',
        githubEventName: 'pull_request',
        githubHeadRef: 'feat@{-1}',
      }),
      undefined,
    )
    assert.equal(
      await resolveCandidateBranch(git, {
        githubActions: 'true',
        githubEventName: 'pull_request',
        githubHeadRef: 'bad..name',
      }),
      undefined,
    )
    assert.equal(calls.filter(c => c[0] === 'check-ref-format').length, 1)
  })
})
