import crypto from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { SOAK_MINUTES } from '../../constants/soak.mts'
import { curlJson } from '../../external-tools/update.mts'
import { parseTag, resolveTarget } from '../auto-bump.mts'
import { fetchTagsQuiet, gitIn, shaIsReachable, splitLines } from '../git.mts'
import { resolveLockstepCandidateAncestry } from './ancestry.mts'
import type { Manifest } from '../types.mts'
import type { VersionPinRow } from '../schema.mts'

export interface LockstepCandidatePlan {
  id: string
  upstream: string
  checkout: string
  baselineSha: string
  candidateSha: string
  candidateTag: string
  publishedAt?: string | undefined
  eligible: boolean
  policy: string
  messages: string[]
  changedFiles: string[]
}

export interface LockstepPlanDependencies {
  git: typeof gitIn
  fetch: typeof fetchTagsQuiet
  reachable: typeof shaIsReachable
  release: (repository: string, tag: string) => unknown
  now: () => number
}

export function readLockstepRelease(
  repoRoot: string,
  repository: string,
  tag: string,
  config: { offline: boolean },
): unknown {
  const opts = { __proto__: null, ...config } as typeof config
  // Match an HTTPS GitHub owner/repository with an optional .git suffix.
  const match = /^https:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(
    repository,
  )
  if (!match) {
    throw new Error(
      'Unsupported release source. Where: lockstep upstream. Wanted a GitHub repository URL. Fix: configure a supported release source.',
    )
  }
  const url = `https://api.github.com/repos/${match[1]}/releases/tags/${encodeURIComponent(tag)}`
  const cache = path.join(
    repoRoot,
    '.cache',
    'vowen',
    'lockstep',
    'releases',
    `${crypto.createHash('sha256').update(url).digest('hex')}.json`,
  )
  if (opts.offline) {
    try {
      return JSON.parse(readFileSync(cache, 'utf8'))
    } catch {
      return undefined
    }
  }
  const release = curlJson(url)
  if (release !== undefined) {
    mkdirSync(path.dirname(cache), { recursive: true })
    writeFileSync(cache, JSON.stringify(release), { mode: 0o600 })
  }
  return release
}

export function lockstepReleaseDate(
  value: unknown,
  tag: string,
): string | undefined {
  if (!value || typeof value !== 'object') {
    return undefined
  }
  const release = value as Record<string, unknown>
  return release['tag_name'] === tag &&
    release['draft'] === false &&
    release['prerelease'] === false &&
    typeof release['published_at'] === 'string' &&
    Number.isFinite(Date.parse(release['published_at']))
    ? release['published_at']
    : undefined
}

export function selectLockstepCandidateTag(
  checkout: string,
  row: VersionPinRow,
  dependencies: LockstepPlanDependencies,
) {
  const tags = splitLines(dependencies.git(checkout, ['tag', '--list'])).filter(
    Boolean,
  )
  const baselineVersion = row.pinned_tag ? parseTag(row.pinned_tag) : undefined
  if (row.pinned_tag && !baselineVersion) {
    throw new Error('Accepted release tag has an ambiguous version scheme.')
  }
  const compatibleTags = baselineVersion
    ? tags.filter(tag => parseTag(tag)?.prefix === baselineVersion.prefix)
    : tags
  const selection = resolveTarget(undefined, compatibleTags, 'track-latest')
  const candidateTag = selection.targetTag
  if (!candidateTag) {
    throw new Error(
      `Cannot select a stable release. Where: ${row.id}. Saw ${selection.skipReason ?? 'no release tag'}. Fix: resolve missing or ambiguous release metadata.`,
    )
  }
  return { __proto__: null, candidateTag, baselineVersion }
}

export function candidateLockstepEligibility(
  row: VersionPinRow,
  repository: string,
  candidateTag: string,
  baselineVersion: ReturnType<typeof parseTag> | undefined,
  dependencies: LockstepPlanDependencies,
) {
  const messages: string[] = []
  const publishedAt = lockstepReleaseDate(
    dependencies.release(repository, candidateTag),
    candidateTag,
  )
  if (!publishedAt) {
    messages.push(
      'Published release metadata is unavailable; eligibility is unknown.',
    )
  } else if (
    dependencies.now() - Date.parse(publishedAt) <
    SOAK_MINUTES * 60_000
  ) {
    messages.push(
      'Newest stable release has not completed the vowen soak window.',
    )
  }
  if (row.upgrade_policy === 'locked') {
    messages.push('Locked policy requires an explicit acceptance decision.')
  }
  const candidateVersion = parseTag(candidateTag)
  if (
    row.upgrade_policy === 'major-gate' &&
    (!baselineVersion ||
      candidateVersion?.version.major !== baselineVersion.version.major)
  ) {
    messages.push(
      'Major-version policy requires an explicit acceptance decision.',
    )
  }
  return { __proto__: null, messages, publishedAt }
}

export function planLockstepCandidate(
  repoRoot: string,
  row: VersionPinRow,
  manifest: Manifest,
  options: {
    offline?: boolean | undefined
    dependencies?: Partial<LockstepPlanDependencies> | undefined
  } = {},
): LockstepCandidatePlan {
  const dependencies: LockstepPlanDependencies = {
    git: gitIn,
    fetch: fetchTagsQuiet,
    reachable: shaIsReachable,
    now: Date.now,
    release: (repository, tag) =>
      readLockstepRelease(repoRoot, repository, tag, {
        offline: options.offline === true,
      }),
    ...options.dependencies,
  }
  const upstream = manifest.upstreams?.[row.upstream]
  if (!upstream?.submodule || !upstream.repo || !row.pinned_sha) {
    throw new Error(
      `Incomplete lockstep baseline. Where: ${row.id}. Wanted repository, materialized submodule and accepted ref. Fix: hydrate the declared upstream.`,
    )
  }
  const checkout = path.resolve(repoRoot, upstream.submodule)
  if (!options.offline && !dependencies.fetch(checkout)) {
    throw new Error(
      `Cannot refresh upstream tags. Where: ${row.id}. Wanted current release refs. Fix: restore network access or use --offline with verified cached inputs.`,
    )
  }
  if (!dependencies.reachable(checkout, row.pinned_sha)) {
    throw new Error(
      `Missing accepted baseline. Where: ${row.id}. Wanted ${row.pinned_sha}. Fix: hydrate the pinned commit before comparison.`,
    )
  }
  const resolve = (reference: string) =>
    dependencies
      .git(checkout, ['rev-parse', '--verify', `${reference}^{commit}`])
      .trim()
  if (row.pinned_tag && resolve(row.pinned_tag) !== row.pinned_sha) {
    throw new Error(
      `Changed release tag. Where: ${row.id}. Saw a tag target different from the accepted SHA. Fix: review upstream provenance before continuing.`,
    )
  }
  const { candidateTag, baselineVersion } = selectLockstepCandidateTag(
    checkout,
    row,
    dependencies,
  )
  const candidateSha = resolve(candidateTag)
  if (!/^[a-f0-9]{40}$/.test(candidateSha)) {
    throw new Error('Invalid candidate commit SHA.')
  }
  if (
    resolveLockstepCandidateAncestry(checkout, row.pinned_sha, candidateSha, {
      baselineTag: row.pinned_tag,
      offline: options.offline,
      git: dependencies.git,
    }) !== row.pinned_sha
  ) {
    throw new Error(
      `Candidate ancestry is unknown or backward. Where: ${row.id}. Saw: no verified ancestry from the accepted SHA; wanted a forward candidate. Fix: restore access to the accepted release tag and retry without --offline, or inspect divergent upstream history.`,
    )
  }
  const { messages, publishedAt } = candidateLockstepEligibility(
    row,
    upstream.repo,
    candidateTag,
    baselineVersion,
    dependencies,
  )
  const changedFiles = dependencies
    .git(checkout, [
      'diff',
      '-z',
      '--name-only',
      '--no-renames',
      row.pinned_sha,
      candidateSha,
      '--',
    ])
    .split('\0')
    .filter(Boolean)
  return {
    id: row.id,
    upstream: row.upstream,
    checkout,
    baselineSha: row.pinned_sha,
    candidateSha,
    candidateTag,
    publishedAt,
    eligible: messages.length === 0,
    policy: row.upgrade_policy,
    messages,
    changedFiles,
  }
}
