/**
 * @file Registry-agnostic release-branch orchestration for the CI publish path.
 *   Version bump commits are created on a temporary
 *   `<channel>-publish-v<version>` branch and commits it with the PR App. npm
 *   opens a pull request for the signed reservation; cargo promotes its bump
 *   after publish succeeds. The PR App needs contents:write and
 *   pull_requests:write. Shared by both registry lanes.
 */

import { errorMessage } from '@fleet/lib-stable/errors/message'
import {
  httpJson,
  HttpResponseError,
} from '@fleet/lib-stable/http-request'

import {
  createBranchRef,
  deleteBranchRef,
  updateBranchRef,
} from '../lib/github-git-refs.mts'
import { logger } from './shared.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

export interface ReleaseEnv {
  // Branch that receives the signed reservation (the dispatch branch, e.g. 'main').
  readonly mainBranch: string
  // Repo in "owner/name" form.
  readonly repo: string
  // PR App token with contents:write — non-default bump branch refs and commit.
  readonly token: string
  // Release App token with contents:write and actions:write — release and workflow operations.
  readonly releaseToken: string
}

export interface ReleaseBranch {
  // The `<channel>-publish-v<version>` branch holding this run's bump commit(s).
  readonly branch: string
  // The resolved CI release environment.
  readonly env: ReleaseEnv
  // The version this branch bumps to — names the `chore: bump version to
  // <version>` commit the reconcile lookups anchor on.
  readonly version: string
}

export interface BumpResult {
  // The release branch this run's bump commit(s) landed on.
  readonly releaseBranch: ReleaseBranch
  // The branch tip SHA to promote at the point required by the registry lane.
  readonly sha: string
  readonly pullRequestUrl?: string | undefined
}

interface GitHubPullRequest {
  readonly head: { readonly sha: string }
  readonly html_url: string
}

/**
 * Resolve the CI release environment (repo, dispatch branch, PR and release App
 * tokens). Throws loud — What / Where / Saw vs. wanted / Fix — when any piece
 * is missing.
 *
 * This is the PROMOTE PREFLIGHT. It runs at bump time, before anything is
 * staged or published, so a missing token refuses while nothing has been paid
 * for — checking at promote time would be AFTER the irreversible registry
 * publish, where the failure strands a live version on a throwaway branch.
 */
export function resolveReleaseEnv(): ReleaseEnv {
  const repo = getEnvValue('GITHUB_REPOSITORY')
  const mainBranch = getEnvValue('GITHUB_REF_NAME')
  // App tokens are explicit: PR App owns the bump branch and commit; Release
  // App owns default-branch promotion. Never fall back to github.token.
  const token = getEnvValue('PR_APP_TOKEN') || ''
  const releaseToken = getEnvValue('RELEASE_APP_TOKEN') || ''
  const missing = [
    ...(repo ? [] : ['GITHUB_REPOSITORY']),
    ...(mainBranch ? [] : ['GITHUB_REF_NAME']),
    ...(token ? [] : ['PR_APP_TOKEN']),
    ...(releaseToken ? [] : ['RELEASE_APP_TOKEN']),
  ]
  if (!repo || !mainBranch || !token || !releaseToken) {
    throw new Error(
      `[release-branch] the CI bump is missing ${missing.join(', ')}.\n` +
        `  Where: the publish workflow's step env.\n` +
        `  Fix: mint PR and release App tokens via their corresponding actions\n` +
        `  and pass them as PR_APP_TOKEN and RELEASE_APP_TOKEN on the publish step.`,
    )
  }
  return { mainBranch, repo, releaseToken, token }
}

/**
 * Branch name for a channel + version, e.g. `npm-publish-v1.4.3`. Distinct,
 * predictable, and greppable so a stranded branch is obvious.
 */
export function releaseBranchName(channel: string, version: string): string {
  return `${channel}-publish-v${version}`
}

/**
 * Create `<channel>-publish-v<version>` at `parentSha`. Idempotent: a leftover
 * branch from an earlier crashed / re-run publish (create returns 422) is
 * force-reset to `parentSha`, so this run's commit(s) land on a clean lineage
 * off the current base.
 */
export async function openReleaseBranch(config: {
  channel: string
  env: ReleaseEnv
  parentSha: string
  version: string
}): Promise<ReleaseBranch> {
  const cfg = { __proto__: null, ...config } as {
    channel: string
    env: ReleaseEnv
    parentSha: string
    version: string
  }
  const { env } = cfg
  const branch = releaseBranchName(cfg.channel, cfg.version)
  try {
    await createBranchRef({
      branch,
      repo: env.repo,
      sha: cfg.parentSha,
      token: env.token,
    })
  } catch (e) {
    const status =
      e instanceof HttpResponseError ? e.response.status : undefined
    if (status !== 422) {
      throw e
    }
    await updateBranchRef({
      branch,
      force: true,
      repo: env.repo,
      sha: cfg.parentSha,
      token: env.token,
    })
  }
  logger.log(
    `[release-branch] opened ${branch} at ${cfg.parentSha.slice(0, 7)}.`,
  )
  return { branch, env, version: cfg.version }
}

/**
 * Fast-forward the dispatch branch to the release branch tip, then delete the
 * temporary branch. Cargo lands the version commit before tagging and upload.
 * npm uses a reviewed PR.
 *
 * This path is only for a registry lane that has already published. npm uses
 * the PR App to open a reviewed PR before staging, so a protected-branch
 * policy never depends on a Release App bypass.
 *
 * The fast-forward preserves the App's exact signed SHA.
 *
 * `tipSha` is the built + published commit. `force` stays false, so GitHub
 * rejects the advance with 422 when the dispatch branch moved to a commit this
 * one does not descend from — a loud refusal beats silently rewriting work.
 */
export async function promoteReleaseBranch(
  releaseBranch: ReleaseBranch,
  tipSha: string,
): Promise<void> {
  const { branch, env, version } = releaseBranch
  await updateBranchRef({
    branch: env.mainBranch,
    repo: env.repo,
    sha: tipSha,
    token: env.releaseToken,
  })
  logger.success(
    `[release-branch] fast-forwarded ${env.mainBranch} to ${tipSha.slice(0, 7)} ` +
      `("chore: bump version to ${version}") via the release App.`,
  )
  // A leftover temporary branch is untidy, never wrong. Warn rather than throw
  // after the signed reservation has landed on the dispatch branch.
  try {
    await deleteBranchRef({ branch, repo: env.repo, token: env.token })
  } catch (e) {
    logger.warn(
      `[release-branch] ${env.mainBranch} is landed, but removing ${branch} ` +
        `failed: ${errorMessage(e)}. Delete it by hand.`,
    )
  }
}

/**
 * Open or reuse the reviewed PR that lands an npm release reservation.
 */
export async function openReleasePullRequest(
  releaseBranch: ReleaseBranch,
  tipSha: string,
): Promise<string> {
  const { branch, env, version } = releaseBranch
  const { 0: owner } = env.repo.split('/')
  if (!owner) {
    throw new Error(
      `[release-branch] invalid repository identity: ${env.repo}.`,
    )
  }
  const apiUrl = getEnvValue('GITHUB_API_URL') || 'https://api.github.com'
  const headers = {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${env.token}`,
    'content-type': 'application/json',
    'x-github-api-version': '2022-11-28',
  }
  const query = new URLSearchParams({
    base: env.mainBranch,
    head: `${owner}:${branch}`,
    state: 'open',
  })
  const pullsUrl = `${apiUrl}/repos/${env.repo}/pulls?${query.toString()}`
  const existing = await httpJson<GitHubPullRequest[]>(pullsUrl, {
    headers,
    method: 'GET',
    timeout: 30_000,
  })
  const current = existing.find(pull => pull.head.sha === tipSha)
  if (current) {
    logger.success(`[release-branch] using release PR ${current.html_url}.`)
    return current.html_url
  }
  if (existing.length > 0) {
    throw new Error(
      `[release-branch] an open PR already uses ${branch}, but its head does not match ${tipSha}. Update or close that PR before retrying.`,
    )
  }
  const title = `chore: bump version to ${version}`
  const pull = await httpJson<GitHubPullRequest>(
    `${apiUrl}/repos/${env.repo}/pulls`,
    {
      body: JSON.stringify({
        base: env.mainBranch,
        body:
          `This signed release reservation was created by the npm publish workflow. ` +
          'Squash-merge this PR with its title unchanged. Then dispatch the npm publish workflow from the default branch with resume-publish set to true.',
        head: branch,
        title,
      }),
      headers,
      method: 'POST',
      timeout: 30_000,
    },
  )
  logger.success(`[release-branch] opened release PR ${pull.html_url}.`)
  return pull.html_url
}

/**
 * A pre-promotion failure deletes the release branch. After promotion, the
 * signed reservation stays on the dispatch branch for a resumable publish.
 */
export async function discardReleaseBranch(
  releaseBranch: ReleaseBranch,
): Promise<void> {
  const { branch, env } = releaseBranch
  await deleteBranchRef({ branch, repo: env.repo, token: env.token })
  logger.warn(
    `[release-branch] publish failed — removed ${branch}; ` +
      `${env.mainBranch} untouched.`,
  )
}
