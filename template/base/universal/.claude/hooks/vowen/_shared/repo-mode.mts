/*
 * @file The repo-aware mode classifier: which push/land policy governs the
 *   current repo. Three modes - 'keel-admin' (push to the default branch
 *   directly), 'keel' (member, open PRs), 'non-keel' (open PRs, keel rules
 *   may not pertain). Everything else (squash opt-in, producesKeelPack,
 *   publishes, host) stays an orthogonal flag on the returned profile, so a
 *   hook asks its own one-line question instead of matching a product-type enum.
 *
 *   Two "keel" definitions stay deliberate and separate: MODE uses the ROSTER
 *   (governance - is this a keel member, and at what tier), while `scope:
 *   'convention'` in guard.mts uses the STRUCTURAL `.config/vowen/` test
 *   (style - has this repo opted into conventions). A foreign repo carrying
 *   `.config/vowen/` gets conventions but NOT governance. Do not unify them.
 *
 *   Fail-safe degrades to the STRICTER policy: an unresolvable repo reads
 *   'keel'/'member', never 'keel-admin' - a repo we cannot identify must
 *   never be handed the relaxed push policy.
 */

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import rosterJson from '../../../skills/vowen/cascading-commits/lib/vowen-repos.json' with { type: 'json' }

import { gitOut } from './git-branch.mts'
import { isEphemeralPath } from './ephemeral-path.mts'
import { actedOnPath, isKeelRepoRoot } from './vowen-context.mts'
import {
  isKeelOwnerRepo,
  originRemoteUrl,
  ownerRepoFromRemoteUrl,
  slugFromRemoteUrl,
} from './vowen-repos.mts'
import { findRosterRepo, loadRosterFromRepo } from './vowen-roster.mts'

import type { ToolCallPayload } from './payload.mts'
import type { KeelPublishTarget, KeelRepoTier } from './vowen-roster.mts'

export type RepoMode = 'keel-admin' | 'keel' | 'non-keel'

export type RepoHost = 'github.com' | 'ghes' | 'unknown'

export interface RepoProfile {
  readonly mode: RepoMode
  readonly tier: KeelRepoTier | undefined
  readonly optIns: readonly string[]
  readonly producesKeelPack: boolean
  readonly publishes: readonly KeelPublishTarget[]
  readonly host: RepoHost
}

// Identity for a non-keel profile (member-tier flags are meaningless there).
function nonKeelProfile(host: RepoHost): RepoProfile {
  return {
    host,
    mode: 'non-keel',
    optIns: [],
    producesKeelPack: false,
    publishes: ['none'],
    tier: undefined,
  }
}

function keelProfile(config: {
  readonly host: RepoHost
  readonly optIns: readonly string[]
  readonly producesKeelPack: boolean
  readonly publishes: readonly KeelPublishTarget[]
  readonly tier: KeelRepoTier
}): RepoProfile {
  return {
    host: config.host,
    mode: config.tier === 'admin' ? 'keel-admin' : 'keel',
    optIns: config.optIns,
    producesKeelPack: config.producesKeelPack,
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
  producesKeelPack: boolean
  publishes: readonly KeelPublishTarget[]
  tier: KeelRepoTier
} {
  const disk = loadRosterFromRepo(repoRoot)
  const diskEntry = disk ? findRosterRepo(disk, slug) : undefined
  if (diskEntry) {
    return {
      optIns: diskEntry.optIns ?? [],
      producesKeelPack: diskEntry.producesKeelPack === true,
      publishes: diskEntry.publishes,
      tier: diskEntry.tier ?? 'member',
    }
  }
  const staticEntry = (
    rosterJson as {
      repos: ReadonlyArray<{
        name: string
        optIns?: readonly string[] | undefined
        producesKeelPack?: boolean | undefined
        publishes: readonly KeelPublishTarget[]
        tier?: KeelRepoTier | undefined
      }>
    }
  ).repos.find(repo => repo.name === slug)
  return {
    optIns: staticEntry?.optIns ?? [],
    producesKeelPack: staticEntry?.producesKeelPack === true,
    publishes: staticEntry?.publishes ?? ['none'],
    tier: staticEntry?.tier ?? 'member',
  }
}

const PROFILE_CACHE = new Map<string, RepoProfile>()

/**
 * Classify the repo rooted at `repoRoot` into its push/land mode + orthogonal
 * flags. Cached per normalized root (the ROOT_CACHE pattern keel-context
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
  // Confident non-keel carves: cascade repo clones and ephemeral/scratch paths
  // are never keel-governed.
  if (
    normalizedRoot.includes('/.vowen/_keel/repo-clones/') ||
    isEphemeralPath(normalizedRoot)
  ) {
    return nonKeelProfile('unknown')
  }
  const remote = originRemoteUrl(normalizedRoot)
  if (remote) {
    const host = hostFromRemoteUrl(remote)
    const slug = slugFromRemoteUrl(remote)
    const ownerRepo = ownerRepoFromRemoteUrl(remote)
    if (slug && ownerRepo && isKeelOwnerRepo(ownerRepo)) {
      const entry = rosterEntryFor(slug, normalizedRoot)
      return keelProfile({
        host,
        optIns: entry.optIns,
        producesKeelPack: entry.producesKeelPack,
        publishes: entry.publishes,
        tier: entry.tier,
      })
    }
    return nonKeelProfile(host)
  }
  // No remote: structural fallback. A keel marker repo root is keel at the
  // DEFAULT member tier - a structural-only detection cannot prove admin.
  if (isKeelRepoRoot(normalizedRoot)) {
    return keelProfile({
      host: 'unknown',
      optIns: [],
      producesKeelPack: false,
      publishes: ['none'],
      tier: 'member',
    })
  }
  if (gitOut(normalizedRoot, ['rev-parse', '--show-toplevel']) === undefined) {
    // Not a git repo at all: fail-safe to the STRICTER policy.
    return keelProfile({
      host: 'unknown',
      optIns: [],
      producesKeelPack: false,
      publishes: ['none'],
      tier: 'member',
    })
  }
  return nonKeelProfile('unknown')
}

/**
 * Classify from a directory inside the repo - the repo root is resolved first.
 */
export function repoProfileForDir(dir: string): RepoProfile {
  const root = gitOut(dir, ['rev-parse', '--show-toplevel'])
  return repoProfileForRoot(root ?? dir)
}

/**
 * Classify the repo a tool payload acted on (file_path > cd chain > cwd), via
 * keel-context's actedOnPath.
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
