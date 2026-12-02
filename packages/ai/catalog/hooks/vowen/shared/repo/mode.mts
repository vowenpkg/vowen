/*
 * @file The repo-aware mode classifier: which push/land policy governs the
 *   current repo. Three modes - 'vowen-admin' (push to the default branch
 *   directly), 'vowen' (member, open PRs), 'non-vowen' (open PRs, vowen rules
 *   may not pertain). Everything else (squash opt-in, producesVowenPack,
 *   publishes, host) stays an orthogonal flag on the returned profile, so a
 *   hook asks its own one-line question instead of matching a product-type enum.
 *
 *   Two "vowen" definitions stay deliberate and separate: MODE uses the ROSTER
 *   (governance - is this a vowen member, and at what tier), while `scope:
 *   'convention'` in guard.mts uses the STRUCTURAL `.config/` test
 *   (style - has this repo opted into conventions). A foreign repo carrying
 *   `.config/` gets conventions but NOT governance. Do not unify them.
 *
 *   Fail-safe degrades to the STRICTER policy: an unresolvable repo reads
 *   'vowen'/'member', never 'vowen-admin' - a repo we cannot identify must
 *   never be handed the relaxed push policy.
 */

import { normalizePath } from '../normalize-path.mts'

import rosterJson from '../../../../skills/vowen/shared/vowen-repos.json' with { type: 'json' }

import { resolveGitCheckoutFs } from '../../../../../../../.vowen/scripts/git/fs-checkout.mts'
import { isEphemeralPath } from '../ephemeral-path.mts'
import { actedOnPath, isVowenRepoRoot } from '../vowen/context.mts'
import {
  isVowenOwnerRepo,
  originRemoteUrl,
  ownerRepoFromRemoteUrl,
  slugFromRemoteUrl,
} from '../vowen/repos.mts'
import { findRosterRepo, loadRosterFromRepo } from '../vowen/roster.mts'

import type { ToolCallPayload } from '../payload.mts'
import type { VowenPublishTarget, VowenRepoTier } from '../vowen/roster.mts'

export type RepoMode = 'vowen-admin' | 'vowen' | 'non-vowen'

export type RepoHost = 'github.com' | 'ghes' | 'unknown'

export interface RepoProfile {
  readonly mode: RepoMode
  readonly tier: VowenRepoTier | undefined
  readonly optIns: readonly string[]
  readonly producesVowenPack: boolean
  readonly publishes: readonly VowenPublishTarget[]
  readonly host: RepoHost
}

// Identity for a non-vowen profile (member-tier flags are meaningless there).
function nonVowenProfile(host: RepoHost): RepoProfile {
  return {
    host,
    mode: 'non-vowen',
    optIns: [],
    producesVowenPack: false,
    publishes: ['none'],
    tier: undefined,
  }
}

function vowenProfile(config: {
  readonly host: RepoHost
  readonly optIns: readonly string[]
  readonly producesVowenPack: boolean
  readonly publishes: readonly VowenPublishTarget[]
  readonly tier: VowenRepoTier
}): RepoProfile {
  return {
    host: config.host,
    mode: config.tier === 'admin' ? 'vowen-admin' : 'vowen',
    optIns: config.optIns,
    producesVowenPack: config.producesVowenPack,
    publishes: config.publishes,
    tier: config.tier,
  }
}

// The host segment of a remote URL: `git@HOST:org/repo`, `https://HOST/org/repo`,
// `ssh://HOST/org/repo`. 'github.com' -> 'github.com', absent -> 'unknown',
// anything else -> 'ghes'.
function hostFromRemoteUrl(url: string): RepoHost {
  const m = /^(?:git@|https?:\/\/|ssh:\/\/)([^/:]+)/.exec(url)
  const host = m?.[1]
  if (!host) {
    return 'unknown'
  }
  return host === 'github.com' ? 'github.com' : 'ghes'
}

// The roster entry for `slug`, reading disk-first (live tier edits) and falling
// back to the statically-imported JSON (the bundled path, frozen at bundle
// build). Accepts the repoRoot whose disk copy `loadRosterFromRepo` reads, or
// undefined to skip straight to the static fallback.
function rosterEntryFor(
  slug: string,
  repoRoot: string,
): {
  optIns: readonly string[]
  producesVowenPack: boolean
  publishes: readonly VowenPublishTarget[]
  tier: VowenRepoTier
} {
  const disk = loadRosterFromRepo(repoRoot)
  const diskEntry = disk ? findRosterRepo(disk, slug) : undefined
  if (diskEntry) {
    return {
      optIns: diskEntry.optIns ?? [],
      producesVowenPack: diskEntry.producesVowenPack === true,
      publishes: diskEntry.publishes,
      tier: diskEntry.tier ?? 'member',
    }
  }
  const staticEntry = (
    rosterJson as {
      repos: ReadonlyArray<{
        name: string
        optIns?: readonly string[] | undefined
        producesVowenPack?: boolean | undefined
        publishes: readonly VowenPublishTarget[]
        tier?: VowenRepoTier | undefined
      }>
    }
  ).repos.find(repo => repo.name === slug)
  return {
    optIns: staticEntry?.optIns ?? [],
    producesVowenPack: staticEntry?.producesVowenPack === true,
    publishes: staticEntry?.publishes ?? ['none'],
    tier: staticEntry?.tier ?? 'member',
  }
}

const PROFILE_CACHE = new Map<string, RepoProfile>()

/**
 * Classify the repo rooted at `repoRoot` into its push/land mode + orthogonal
 * flags. Cached per normalized root (the ROOT_CACHE pattern vowen-context
 * uses), so a hook's repeated payload lookups are one resolution.
 */
export function repoProfileForRoot(repoRoot: string): RepoProfile {
  const root = normalizePath(repoRoot)
  const cached = PROFILE_CACHE.get(root)
  if (cached) {
    return cached
  }
  const profile = resolveProfile(root)
  PROFILE_CACHE.set(root, profile)
  return profile
}

function resolveProfile(root: string): RepoProfile {
  const normalizedRoot = normalizePath(root)
  // Confident non-vowen carves: sync repo clones and ephemeral/scratch paths
  // are never vowen-governed.
  if (
    normalizedRoot.includes('/.vowen/_vowen/repo-clones/') ||
    isEphemeralPath(normalizedRoot)
  ) {
    return nonVowenProfile('unknown')
  }
  const remote = originRemoteUrl(normalizedRoot)
  if (remote) {
    const host = hostFromRemoteUrl(remote)
    const slug = slugFromRemoteUrl(remote)
    const ownerRepo = ownerRepoFromRemoteUrl(remote)
    if (slug && ownerRepo && isVowenOwnerRepo(ownerRepo)) {
      const entry = rosterEntryFor(slug, normalizedRoot)
      return vowenProfile({
        host,
        optIns: entry.optIns,
        producesVowenPack: entry.producesVowenPack,
        publishes: entry.publishes,
        tier: entry.tier,
      })
    }
    return nonVowenProfile(host)
  }
  // No remote: structural fallback. A vowen marker repo root is vowen at the
  // DEFAULT member tier - a structural-only detection cannot prove admin.
  if (isVowenRepoRoot(normalizedRoot)) {
    return vowenProfile({
      host: 'unknown',
      optIns: [],
      producesVowenPack: false,
      publishes: ['none'],
      tier: 'member',
    })
  }
  if (resolveGitCheckoutFs(normalizedRoot) === undefined) {
    // Not a git repo at all: fail-safe to the STRICTER policy.
    return vowenProfile({
      host: 'unknown',
      optIns: [],
      producesVowenPack: false,
      publishes: ['none'],
      tier: 'member',
    })
  }
  return nonVowenProfile('unknown')
}

/**
 * Classify from a directory inside the repo - the repo root is resolved first.
 */
export function repoProfileForDir(dir: string): RepoProfile {
  const root = resolveGitCheckoutFs(dir)?.root
  return repoProfileForRoot(root ?? dir)
}

/**
 * Classify the repo a tool payload acted on (file_path > cd chain > cwd), via
 * vowen-context's actedOnPath.
 */
export function repoProfileForPayload(payload: ToolCallPayload): RepoProfile {
  return repoProfileForDir(actedOnPath(payload))
}

/**
 * The mode for a directory: a thin convenience for hooks that only need the
 * push/land enum, not the full profile.
 */
export function repoModeForDir(dir: string): RepoMode {
  return repoProfileForDir(dir).mode
}

// Used by tests to reset the cache between fixtures.
export function clearRepoProfileCache(): void {
  PROFILE_CACHE.clear()
}
