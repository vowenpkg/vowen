import { readFileSync } from 'node:fs'
import path from 'node:path'

import { runCapture } from '../../registry/shared.mts'

interface PullRequestRecord {
  base?:
    | {
        ref?: unknown | undefined
        repo?: { full_name?: unknown | undefined } | null | undefined
      }
    | null
    | undefined
  draft?: unknown | undefined
  head?:
    | {
        ref?: unknown | undefined
        sha?: unknown | undefined
        repo?: { full_name?: unknown | undefined } | null | undefined
      }
    | null
    | undefined
  merged?: unknown | undefined
  number?: unknown | undefined
  state?: unknown | undefined
  title?: unknown | undefined
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

interface AppliedPackReceipt extends Record<string, unknown> {
  readonly oci: Record<string, unknown>
  readonly ref: string
}

function isOciDigest(value: unknown): value is string {
  return typeof value === 'string' && /^sha256:[a-f\d]{64}$/u.test(value)
}

function isAppliedPackReceipt(value: unknown): value is AppliedPackReceipt {
  if (
    !record(value) ||
    typeof value['checkedAt'] !== 'number' ||
    typeof value['ref'] !== 'string'
  ) {
    return false
  }
  const oci = value['oci']
  if (!record(oci)) {
    return false
  }
  const revision = oci['revision']
  return (
    typeof revision === 'string' &&
    /^[a-f\d]{40}$/u.test(revision) &&
    value['ref'] === revision &&
    isOciDigest(oci['manifestDigest']) &&
    isOciDigest(oci['configDigest']) &&
    typeof oci['created'] === 'string' &&
    Number.isFinite(Date.parse(oci['created'])) &&
    Array.isArray(oci['layerDigests']) &&
    oci['layerDigests'].length > 0 &&
    oci['layerDigests'].every(digest => isOciDigest(digest))
  )
}

export function readAppliedVowenPackRef(cwd: string): string {
  let receipt: unknown
  let appliedRef: string
  try {
    receipt = JSON.parse(
      readFileSync(
        path.join(cwd, '.cache/vowen/vowen/ensure-current.json'),
        'utf8',
      ),
    )
    appliedRef = readFileSync(
      path.join(cwd, '.cache/vowen/vowen/bundle-applied'),
      'utf8',
    ).trim()
  } catch {
    throw new Error(
      'Applied vowen-pack receipt is missing. Where: .cache/vowen/vowen. Fix: run the bootstrap ensure-current operation before resuming the release.',
    )
  }
  if (
    !isAppliedPackReceipt(receipt) ||
    !/^[a-f\d]{40}$/u.test(receipt['ref']) ||
    appliedRef !== receipt['ref']
  ) {
    throw new Error(
      'Applied vowen-pack receipt is invalid or does not match the installed pack. Where: ensure-current.json and bundle-applied. Saw a missing or inconsistent immutable ref, OCI revision, or digest; wanted the verified applied pack identity. Fix: run the bootstrap ensure-current operation before resuming the release.',
    )
  }
  return receipt['ref']
}

function releasePullRequestIdentity(
  url: string,
  repository: string,
): { number: number; repository: string } {
  const parsed = new URL(url)
  const segments = parsed.pathname.split('/').filter(Boolean)
  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname !== 'github.com' ||
    segments.length !== 4 ||
    segments[2] !== 'pull' ||
    !/^[1-9]\d*$/u.test(segments[3] ?? '') ||
    `${segments[0]}/${segments[1]}`.toLowerCase() !== repository.toLowerCase()
  ) {
    throw new Error(
      'Release PR URL does not match the local repository. Where: pending release URL. Saw another repository or invalid PR path; wanted this checkout. Fix: inspect the workflow log before retrying.',
    )
  }
  return { number: Number(segments[3]), repository }
}

function parsePullRequest(
  value: unknown,
  identity: { number: number; repository: string },
  defaultBranch: string,
): { headSha: string; merged: boolean; title: string; version: string } {
  if (!record(value)) {
    throw new Error('GitHub returned malformed release PR metadata.')
  }
  const pull = value as PullRequestRecord
  const title = pull.title
  const version = releaseVersion(title)
  const headSha = pull.head?.sha
  if (
    typeof title !== 'string' ||
    version === undefined ||
    !isCommitSha(headSha)
  ) {
    throw new Error(
      'Release PR metadata does not match the signed npm reservation. Where: PR head, title, or base. Saw an unrelated or changed PR; wanted the exact open npm-publish-v<version> bump into the default branch. Fix: inspect the PR before retrying.',
    )
  }
  const invalidMetadata = [
    pull.number !== identity.number,
    !(
      pull.state === 'open' ||
      (pull.state === 'closed' && pull.merged === true)
    ),
    pull.draft !== false,
    !repositoriesMatch(pull, identity.repository),
    pull.base?.ref !== defaultBranch,
    pull.head?.ref !== `npm-publish-v${version}`,
  ].some(Boolean)
  if (invalidMetadata) {
    throw new Error(
      'Release PR metadata does not match the signed npm reservation. Where: PR head, title, or base. Saw an unrelated or changed PR; wanted the exact open npm-publish-v<version> bump into the default branch. Fix: inspect the PR before retrying.',
    )
  }
  return { headSha, merged: pull.merged === true, title, version }
}

function releaseVersion(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  // Matches a three-part numeric semver version with an optional prerelease.
  return /^chore: bump version to ((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?)$/u.exec(
    value,
  )?.[1]
}

function repositoriesMatch(
  pull: PullRequestRecord,
  repository: string,
): boolean {
  return (
    matchesRepository(pull.head?.repo?.full_name, repository) &&
    matchesRepository(pull.base?.repo?.full_name, repository)
  )
}

function matchesRepository(value: unknown, repository: string): boolean {
  return (
    typeof value === 'string' &&
    value.toLowerCase() === repository.toLowerCase()
  )
}

function isCommitSha(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{40}$/iu.test(value)
}

async function captureChecked(
  capture: typeof runCapture,
  cwd: string,
  args: string[],
  message: string,
): Promise<string> {
  const result = await capture('gh', args, cwd)
  if (result.code !== 0) {
    throw new Error(message)
  }
  return result.stdout.trim()
}

export function isNpmReleaseMergeTitle(
  title: string,
  mergeTitle: string,
  pullRequestNumber: number,
): boolean {
  return (
    mergeTitle === title || mergeTitle === `${title} (#${pullRequestNumber})`
  )
}

function isVerifiedNpmReleaseMerge(
  mergeVerification: string,
  mergeCommitSha: string,
  title: string,
  pullRequestNumber: number,
): boolean {
  const {
    0: verifiedSha,
    1: verifiedSignature,
    2: mergeTitle,
  } = mergeVerification.split('\t')
  return (
    verifiedSha === mergeCommitSha &&
    verifiedSignature === 'true' &&
    isNpmReleaseMergeTitle(title, mergeTitle ?? '', pullRequestNumber)
  )
}

export async function mergeNpmReleaseReservation(config: {
  cwd: string
  repository: string
  pullRequestUrl: string
  capture?: typeof runCapture | undefined
}): Promise<{
  headSha: string
  mergeCommitSha: string
  title: string
  version: string
}> {
  const capture = config.capture ?? runCapture
  const identity = releasePullRequestIdentity(
    config.pullRequestUrl,
    config.repository,
  )
  const repositoryInfo = await captureChecked(
    capture,
    config.cwd,
    [
      'api',
      `repos/${config.repository}`,
      '--jq',
      '[.default_branch, (.permissions.admin | tostring)] | @tsv',
    ],
    'Could not verify local GitHub admin access and the repository default branch.',
  )
  const { 0: defaultBranch, 1: admin } = repositoryInfo.split('\t')
  if (!defaultBranch) {
    throw new Error('GitHub did not return the repository default branch.')
  }
  const pullRaw = await captureChecked(
    capture,
    config.cwd,
    ['api', `repos/${config.repository}/pulls/${identity.number}`],
    'Could not read the release PR metadata.',
  )
  let pullMetadata: unknown
  try {
    pullMetadata = JSON.parse(pullRaw)
  } catch {
    throw new Error('GitHub returned malformed release PR metadata.')
  }
  const pull = parsePullRequest(pullMetadata, identity, defaultBranch)
  const commitCount = await captureChecked(
    capture,
    config.cwd,
    [
      'api',
      `repos/${config.repository}/pulls/${identity.number}/commits`,
      '--jq',
      'length | tostring',
    ],
    'Could not verify the release PR commit count.',
  )
  if (commitCount !== '1') {
    throw new Error(
      'Release PR must contain exactly one signed npm bump commit. Where: PR commits. Saw a different count; wanted the generated release reservation commit. Fix: restore the single signed bump commit before retrying.',
    )
  }
  const commitRaw = await captureChecked(
    capture,
    config.cwd,
    [
      'api',
      `repos/${config.repository}/commits/${pull.headSha}`,
      '--jq',
      '[.sha, (.commit.verification.verified | tostring)] | @tsv',
    ],
    'Could not verify the release PR head signature.',
  )
  const { 0: verifiedSha, 1: verifiedSignature } = commitRaw.split('\t')
  if (verifiedSha !== pull.headSha || verifiedSignature !== 'true') {
    throw new Error(
      'Release PR head is not a GitHub-verified signed commit. Where: PR head SHA. Saw an unverified or changed commit; wanted the exact signed release bump. Fix: restore the signed bump commit before retrying.',
    )
  }
  if (!pull.merged) {
    if (admin !== 'true') {
      throw new Error(
        'Local GitHub identity lacks repository admin access. Where: PR squash merge. Saw no verified admin permission; wanted the authorized local control identity. Fix: sign in with an authorized GitHub account.',
      )
    }
    await captureChecked(
      capture,
      config.cwd,
      [
        'pr',
        'merge',
        config.pullRequestUrl,
        '--squash',
        '--admin',
        '--match-head-commit',
        pull.headSha,
        '--subject',
        pull.title,
      ],
      'Could not squash-merge the verified release reservation PR.',
    )
  }
  const mergeRaw = await captureChecked(
    capture,
    config.cwd,
    [
      'api',
      `repos/${config.repository}/pulls/${identity.number}`,
      '--jq',
      '[.merged, .merge_commit_sha] | map(tostring) | @tsv',
    ],
    'Could not verify the release reservation merge.',
  )
  const { 0: merged, 1: mergeCommitSha } = mergeRaw.split('\t')
  if (
    merged !== 'true' ||
    !mergeCommitSha ||
    !/^[a-f\d]{40}$/iu.test(mergeCommitSha)
  ) {
    throw new Error('GitHub did not report the release PR squash merge SHA.')
  }
  const mergeVerification = await captureChecked(
    capture,
    config.cwd,
    [
      'api',
      `repos/${config.repository}/commits/${mergeCommitSha}`,
      '--jq',
      '[.sha, (.commit.verification.verified | tostring), (.commit.message | split("\\n")[0])] | @tsv',
    ],
    'Could not verify the squash-merge commit.',
  )
  if (
    !isVerifiedNpmReleaseMerge(
      mergeVerification,
      mergeCommitSha,
      pull.title,
      identity.number,
    )
  ) {
    throw new Error(
      'GitHub did not verify the exact title-preserving squash commit. Where: merge commit. Saw a missing signature, changed SHA, or changed title; wanted the verified squash of the signed bump. Fix: inspect the merged commit before resuming publish.',
    )
  }
  return { ...pull, mergeCommitSha }
}

export async function completeNpmReleaseReservation(config: {
  cwd: string
  repository: string
  pullRequestUrl: string
  capture?: typeof runCapture | undefined
  resume: (
    coverageToolingRef: string,
    reservation: { headSha: string; title: string; version: string },
  ) => Promise<void>
}): Promise<void> {
  const coverageToolingRef = readAppliedVowenPackRef(config.cwd)
  const reservation = await mergeNpmReleaseReservation(config)
  await config.resume(coverageToolingRef, reservation)
}
