import process from 'node:process'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { getGhToken } from '@fleet/lib-stable/env/github'
import { createTagRef } from '../../lib/github-git-refs.mts'
import { logger, rootPath, runCapture } from '../../registry/shared.mts'

function remoteTagRefs(output: string): Map<string, string> {
  const refs = new Map<string, string>()
  const lines = output.trim().split(/\r?\n/u)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const parts = lines[i]!.split(/\s+/u)
    const sha = parts[0]
    const ref = parts[1]
    if (sha && ref) {
      refs.set(ref, sha)
    }
  }
  return refs
}

export async function ensureLocalTag(
  tagName: string,
  commit: string | undefined,
): Promise<boolean> {
  const tagCheck = await runCapture(
    'git',
    ['rev-parse', '-q', '--verify', `refs/tags/${tagName}`],
    rootPath,
  )
  if (tagCheck.code === 0) {
    if (commit) {
      const tagged = await runCapture(
        'git',
        ['rev-parse', `${tagName}^{commit}`],
        rootPath,
      )
      if (tagged.code !== 0 || tagged.stdout.trim() !== commit) {
        logger.fail(
          `Release tag mismatch at ${tagName}: saw ${tagged.stdout.trim() || 'unresolved commit'}, expected staged commit ${commit}. Restore the release tag before publishing the release.`,
        )
        return false
      }
    }
    return true
  }
  // `git tag <name> <commit-ish>` is the same call with one more argument — no
  // separate code path to drift.
  const tagArgs = commit ? [tagName, commit] : [tagName]
  const created = await runCapture('git', ['tag', ...tagArgs], rootPath)
  if (created.code !== 0) {
    logger.fail(
      `could not create tag ${tagName}${commit ? ` at ${commit}` : ''}`,
    )
    process.exitCode = 1
    return false
  }
  logger.log(
    `Created tag ${tagName}${commit ? ` at ${commit.slice(0, 12)} (the staged content commit)` : ''}.`,
  )
  return true
}

export async function pushTagToOrigin(tagName: string): Promise<boolean> {
  const pushed = await runCapture('git', ['push', 'origin', tagName], rootPath)
  if (pushed.code === 0) {
    return true
  }
  const remote = await runCapture(
    'git',
    [
      'ls-remote',
      '--tags',
      'origin',
      `refs/tags/${tagName}`,
      `refs/tags/${tagName}^{}`,
    ],
    rootPath,
  )
  if (remote.code === 0 && remote.stdout.includes(`refs/tags/${tagName}`)) {
    const entries = remoteTagRefs(remote.stdout)
    const remoteCommit =
      entries.get(`refs/tags/${tagName}^{}`) ??
      entries.get(`refs/tags/${tagName}`)
    const local = await runCapture(
      'git',
      ['rev-parse', `${tagName}^{commit}`],
      rootPath,
    )
    if (
      local.code !== 0 ||
      !remoteCommit ||
      remoteCommit !== local.stdout.trim()
    ) {
      logger.fail(
        `Release tag mismatch on origin at ${tagName}: saw ${remoteCommit || 'unresolved commit'}, expected local commit ${local.stdout.trim() || 'unresolved commit'}. Restore the release tag before publishing the release.`,
      )
      return false
    }
    logger.log(`Tag ${tagName} already on origin; continuing.`)
    return true
  }
  const apiRepo = getEnvValue('GITHUB_REPOSITORY')
  const apiToken = getEnvValue('RELEASE_APP_TOKEN') || getGhToken() || ''
  const tagSha = await runCapture(
    'git',
    ['rev-parse', `refs/tags/${tagName}`],
    rootPath,
  )
  if (!apiRepo || !apiToken || tagSha.code !== 0) {
    logger.fail(
      `could not push tag ${tagName} to origin (git push exited ${pushed.code}) ` +
        `and origin does not carry it.\n` +
        `  Saw vs wanted: refs/tags/${tagName} missing on origin.\n` +
        `  Fix: resolve the push (auth? protected ref? network?) - in CI, set ` +
        `GITHUB_REPOSITORY and an App token env - and re-run the reconcile below.`,
    )
    process.exitCode = 1
    return false
  }
  await createTagRef({
    repo: apiRepo,
    sha: tagSha.stdout.trim(),
    tag: tagName,
    token: apiToken,
  })
  logger.log(`Created tag ${tagName} on origin via the GitHub API.`)
  return true
}

export async function verifyRemoteTagCommit(
  tagName: string,
  expectedCommit: string,
): Promise<boolean> {
  const remote = await runCapture(
    'git',
    [
      'ls-remote',
      '--tags',
      'origin',
      `refs/tags/${tagName}`,
      `refs/tags/${tagName}^{}`,
    ],
    rootPath,
  )
  if (remote.code !== 0) {
    logger.fail(`Cannot verify reserved tag ${tagName} on origin.`)
    return false
  }
  const refs = remoteTagRefs(remote.stdout)
  const actual =
    refs.get(`refs/tags/${tagName}^{}`) ?? refs.get(`refs/tags/${tagName}`)
  if (actual !== expectedCommit) {
    logger.fail(
      `Reserved tag ${tagName} does not resolve to staged source ${expectedCommit}; saw ${actual ?? 'no remote tag'}.`,
    )
    return false
  }
  return true
}
