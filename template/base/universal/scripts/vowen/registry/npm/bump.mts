/**
 * @file Version-bump orchestration for the npm-publish CI path: resolve the
 *   repo-overlay-or-canonical bump script, run it, then commit the bumped
 *   files via the GitHub git-objects API for a signed commit without a local
 *   GPG key.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { commitViaGithubApi } from '../../lib/commit-via-github-api.mts'
import { deleteBranchRef } from '../../lib/github-git-refs.mts'
import { resolveReleaseSubject } from '../../release/subject.mts'
import {
  discardReleaseBranch,
  openReleaseBranch,
  openReleasePullRequest,
  resolveReleaseEnv,
} from '../release-branch.mts'
import { logger, rootPath, runCapture, runInherit } from '../shared.mts'
import { readPackageJson } from './shared.mts'
import { resolveNpmWorkspaceLayout } from './workspace.mts'
import { assertNpmReleaseNotAbandoned } from '../../release/record/npm.mts'

import type { BumpResult } from '../release-branch.mts'

/**
 * Resolve the bump script overlay-first: a repo-specific scripts/repo/bump.mts
 * (monorepo / custom bumps, e.g. keel-registry) wins over the canonical
 * scripts/vowen/release/bump/run.mts — the same .config/repo-over-.config/vowen
 * precedence the rest of the keel uses. `root` is injectable for tests.
 */
export function resolveBumpScript(root: string = rootPath): string {
  const repoBump = path.join(root, 'scripts', 'repo', 'bump.mts')
  return existsSync(repoBump)
    ? repoBump
    : path.join(root, 'scripts', 'keel', 'release', 'bump', 'run.mts')
}

async function rebuildPublishArtifacts(): Promise<void> {
  for (const args of [
    ['run', 'build'],
    ['run', '--if-present', 'build:publish'],
  ]) {
    const status = await runInherit('pnpm', args, rootPath)
    if (status !== 0) {
      throw new Error(`[bump] post-bump ${args.at(-1)} exited ${status}`)
    }
  }
}

async function resumePublishNpmBump(config: {
  env: ReturnType<typeof resolveReleaseEnv>
  files: readonly string[]
  parentSha: string
  reuseVerifiedBuild: boolean
  version: string
}): Promise<BumpResult> {
  if (config.files.length > 0) {
    throw new Error(
      '[bump] reserved release resume changed files; wanted an unchanged signed release commit.',
    )
  }
  const releaseBranch = {
    branch: config.env.mainBranch,
    env: config.env,
    version: config.version,
  }
  logger.log(`[reserved-source] ${config.parentSha}`)
  logger.log(
    `[bump] resuming reserved ${config.version} from ${config.parentSha.slice(0, 7)}.`,
  )
  if (config.reuseVerifiedBuild) {
    logger.log(
      '[bump] reusing verified publish build from the reserved source.',
    )
  } else {
    await rebuildPublishArtifacts()
  }
  return { releaseBranch, sha: config.parentSha }
}

async function includeNewSubjectChangelog(files: string[]): Promise<void> {
  const { changelogPath } = resolveReleaseSubject(rootPath)
  const relativeChangelog = normalizePath(
    path.relative(rootPath, changelogPath),
  )
  if (!existsSync(changelogPath) || files.includes(relativeChangelog)) {
    return
  }
  const untracked = await runCapture(
    'git',
    [
      'ls-files',
      '--others',
      '--exclude-standard',
      '-z',
      '--',
      relativeChangelog,
    ],
    rootPath,
  )
  if (untracked.code !== 0) {
    throw new Error(
      `[bump] changelog status failed for ${relativeChangelog}: git exited ${untracked.code}; wanted 0. Repair the checkout before reserving the version.`,
    )
  }
  if (untracked.stdout.split('\0').includes(relativeChangelog)) {
    files.push(relativeChangelog)
  }
}

export async function runBump(config: {
  dryRun: boolean
  nightlyVersion?: string | undefined
  releaseAs?: string | undefined
  resumePublish?: boolean | undefined
}): Promise<BumpResult | undefined> {
  const cfg = { __proto__: null, ...config } as {
    dryRun: boolean
    nightlyVersion?: string | undefined
    releaseAs?: string | undefined
    resumePublish?: boolean | undefined
  }
  if (cfg.resumePublish) {
    return await runReservedBump(cfg.dryRun)
  }
  const args = [resolveBumpScript(), '--write-only']
  if (cfg.releaseAs) {
    args.push('--release-as', cfg.releaseAs)
  }
  if (cfg.nightlyVersion) {
    args.push('--nightly-version', cfg.nightlyVersion)
  }
  if (cfg.dryRun) {
    args.push('--dry-run')
  }
  const code = await runInherit(process.execPath, args, rootPath)
  if (code !== 0) {
    throw new Error(`[bump] bump script exited ${code}`)
  }
  if (cfg.dryRun) {
    logger.log('[bump] dry-run — previewed, nothing committed.')
    return
  }
  // Bump output can change manifest versions, so regenerate only the lockfile
  // before collecting the signed commit.
  const lockfileRegen = await runInherit(
    'pnpm',
    ['install', '--lockfile-only', '--no-frozen-lockfile'],
    rootPath,
  )
  if (lockfileRegen !== 0) {
    throw new Error(`[bump] lockfile regen exited ${lockfileRegen}`)
  }
  const files = await getChangedBumpFiles()
  await includeNewSubjectChangelog(files)
  const env = resolveReleaseEnv()
  const parent = await runCapture('git', ['rev-parse', 'HEAD'], rootPath)
  const version = readPackageJson().version
  const parentSha = parent.stdout.trim()
  const releaseBranch = await openReleaseBranch({
    channel: 'npm',
    env,
    parentSha,
    version,
  })
  return await createReleaseBump({
    env,
    files,
    parentSha,
    releaseBranch,
    version,
  })
}

async function runReservedBump(
  dryRun: boolean,
): Promise<BumpResult | undefined> {
  const { sourceSha, version, files } = await readReservedNpmReleaseSource()
  if (dryRun) {
    logger.log(`[bump] dry-run — reserved ${version} at ${sourceSha}.`)
    return
  }
  const verifiedBuildSha = getEnvValue('KEEL_VERIFIED_PUBLISH_BUILD_SHA')
  await assertReservedNpmReleaseRecords(version, sourceSha)
  assertReservedBuildMatches(verifiedBuildSha, sourceSha)
  return await resumePublishNpmBump({
    env: resolveReleaseEnv(),
    files,
    parentSha: sourceSha,
    reuseVerifiedBuild: Boolean(verifiedBuildSha),
    version,
  })
}

export async function readReservedNpmReleaseSource(
  options: { root?: string | undefined } = {},
): Promise<{
  sourceSha: string
  version: string
  files: string[]
}> {
  const root = options.root ?? rootPath
  const version = readPackageJson(root).version
  const probeOptions = { captureStderr: true }
  const results = await Promise.all([
    runCapture('git', ['rev-parse', 'HEAD'], root, probeOptions),
    runCapture('git', ['diff', '--name-only'], root, probeOptions),
    runCapture(
      'git',
      [
        'log',
        '-1',
        '--format=%H%x00%s',
        '--fixed-strings',
        '--grep',
        `chore: bump version to ${version}`,
        'HEAD',
      ],
      root,
      probeOptions,
    ),
    runCapture('git', ['status', '--porcelain'], root, probeOptions),
  ])
  const parent = results[0]!
  const diff = results[1]!
  const releaseCommit = results[2]!
  const status = results[3]!
  const probes = [
    ['rev-parse HEAD', parent],
    ['diff --name-only', diff],
    ['release bump in HEAD history', releaseCommit],
    ['status --porcelain', status],
  ] as const
  const failed = probes.find(([, result]) => result.code !== 0)
  if (failed) {
    const { 0: name, 1: result } = failed
    const stderr = result.stderr ?? ''
    const reason = /not a git repository/iu.test(stderr)
      ? 'not-a-git-repository'
      : /dubious ownership/iu.test(stderr)
        ? 'dubious-ownership'
        : stderr
          ? 'other-stderr'
          : 'empty-stderr'
    throw new Error(
      `[bump] reserved release Git probe failed at ${root}: ${name} exited ${result.code} (${reason}); wanted the signed bump commit for ${version}. Fix: inspect the checkout and Git command environment before staging.`,
    )
  }
  const releaseRecord = releaseCommit.stdout.trim().split('\0')
  const { 0: releaseSha, 1: releaseSubject } = releaseRecord
  if (!releaseSha || !isReservedNpmBumpSubject(releaseSubject ?? '', version)) {
    throw new Error(
      `[bump] reserved release history mismatch at ${root}: the current default branch does not contain the bump commit for ${version}. Fix: merge its release PR, then dispatch the publish workflow from the default branch.`,
    )
  }
  if (status.stdout.trim() !== '') {
    throw new Error(
      `[bump] reserved release checkout is dirty at ${root}; wanted a clean merged release source. Fix: remove local or staged changes and retry from the default branch.`,
    )
  }
  return {
    files: diff.stdout.split(/\r?\n/u).filter(Boolean),
    sourceSha: releaseSha,
    version,
  }
}

export function isReservedNpmBumpSubject(
  subject: string,
  version: string,
): boolean {
  const expectedSubject = `chore: bump version to ${version}`
  if (subject === expectedSubject) {
    return true
  }
  if (!subject.startsWith(expectedSubject)) {
    return false
  }
  const suffix = subject.slice(expectedSubject.length)
  if (!suffix.startsWith(' (#') || !suffix.endsWith(')')) {
    return false
  }
  return /^[1-9]\d*$/u.test(suffix.slice(3, -1))
}

async function assertReservedNpmReleaseRecords(
  version: string,
  sourceSha: string,
): Promise<void> {
  const layout = resolveNpmWorkspaceLayout(rootPath)
  const packages = layout.kind === 'multi' ? layout.packages : [layout.subject!]
  for (const pkg of packages) {
    await assertNpmReleaseNotAbandoned({
      registry: 'npm',
      name: pkg.name,
      version,
      sourceSha,
    })
  }
}

function assertReservedBuildMatches(
  verifiedBuildSha: string | undefined,
  sourceSha: string,
): void {
  if (verifiedBuildSha && getEnvValue('GITHUB_ACTIONS') !== 'true') {
    throw new Error(
      '[bump] verified publish build SHA requires GitHub Actions; wanted the build from this release job.',
    )
  }
  if (verifiedBuildSha && verifiedBuildSha !== sourceSha) {
    throw new Error(
      '[bump] verified publish build SHA does not match the reserved source; wanted the exact signed bump commit.',
    )
  }
}

async function getChangedBumpFiles(): Promise<string[]> {
  const diff = await runCapture('git', ['diff', '--name-only'], rootPath)
  return diff.stdout
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean)
}

async function createReleaseBump(input: {
  env: ReturnType<typeof resolveReleaseEnv>
  files: string[]
  parentSha: string
  releaseBranch: Awaited<ReturnType<typeof openReleaseBranch>>
  version: string
}): Promise<BumpResult> {
  const { env, files, parentSha, releaseBranch, version } = input
  let reserved = false
  try {
    let sha = parentSha
    if (files.length > 0) {
      const baseTree = await runCapture(
        'git',
        ['rev-parse', 'HEAD^{tree}'],
        rootPath,
      )
      const commitFiles = files.map(p => ({
        __proto__: null,
        content: readFileSync(path.join(rootPath, p), 'utf8'),
        path: p,
      }))
      sha = await commitViaGithubApi({
        baseTreeSha: baseTree.stdout.trim(),
        branch: releaseBranch.branch,
        files: commitFiles,
        message: `chore: bump version to ${version}`,
        parentSha,
        repo: env.repo,
        token: env.token,
      })
    }
    if (files.length > 0) {
      reserved = true
      const pullRequestUrl = await openReleasePullRequest(releaseBranch, sha)
      logger.success(
        `[bump] ${version} is ready for review at ${pullRequestUrl}; npm staging waits for merge.`,
      )
      return { releaseBranch, sha, pullRequestUrl }
    }
    reserved = true
    await deleteBranchRef({
      branch: releaseBranch.branch,
      repo: env.repo,
      token: env.token,
    })
    logger.success(
      `[bump] ${version} is already present on ${env.mainBranch}; no bump PR is needed.`,
    )
    logger.log('[bump] rebuilding dist/ from the current source…')
    await rebuildPublishArtifacts()
    return { releaseBranch, sha }
  } catch (e) {
    if (!reserved) {
      await discardReleaseBranch(releaseBranch)
    }
    throw e
  }
}
