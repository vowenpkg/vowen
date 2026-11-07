/*
 * @file Keel-repo membership, shared by the hooks that need to know "is this
 *   one of ours?":
 *
 *   - `cross-repo-guard` — blocks `../<keel-repo>/…` sibling-path imports.
 *   - `no-non-keel-push-guard` — blocks `git push` to a repo not in the keel
 *     (a non-keel repo never has the keel hook chain installed, so the guard
 *     lives agent-side and must know the roster itself).
 *
 *   Membership DERIVES from the canonical roster
 *   (`cascading-commits/lib/vowen-repos.json`) — the single source of truth for
 *   the keel. Do NOT hand-maintain a second list here: add/remove repos in that
 *   JSON. The consumers (cross-repo-guard, no-non-keel-push-guard, …) run as
 *   per-hook `.mts` — NOT in the dispatch bundle — so Node resolves this JSON
 *   import at load. (Were a consumer ever bundled, rolldown would inline the JSON
 *   so bundle code still never reads the file at runtime.) See
 *   docs/vowen/agents.md/single-source-of-truth.md. A repo that should be a keel
 *   member WITHOUT being a cascade target is expressed as a field in that JSON,
 *   never as a divergent array here.
 */

export {
  originOwnerRepoSync as originOwnerRepo,
  originRemoteUrlSync as originRemoteUrl,
  originSlugSync as originSlug,
  ownerRepoFromRemoteUrl,
  slugFromRemoteUrl,
} from '@fleet/lib-stable/git/remote'

import keelRosterJson from '../../../skills/vowen/cascading-commits/lib/vowen-repos.json' with { type: 'json' }
import { sortedStrings } from './sorted-by.mts'

// All under the example-org org; names match the GitHub repo slug
// (`github.com:example-org/<name>`). Sorted for stable diffs — membership lookups
// are order-independent (see KEEL_REPO_SET).
export const KEEL_REPO_NAMES: readonly string[] = sortedStrings(
  keelRosterJson.repos.map(repo => repo.name),
)

const KEEL_REPO_SET: ReadonlySet<string> = new Set(KEEL_REPO_NAMES)

const KEEL_OWNER_REPO_SET: ReadonlySet<string> = new Set(
  keelRosterJson.repos.map(repo =>
    `${repo.owner ?? 'example-org'}/${repo.name}`.toLowerCase(),
  ),
)

/**
 * True when `slug` (a bare repo name like `keel-cli`) is a keel member.
 * Case-insensitive — GitHub slugs are case-insensitive and remotes can be typed
 * in any case.
 */
export function isKeelRepo(slug: string): boolean {
  return KEEL_REPO_SET.has(slug.toLowerCase())
}

/**
 * True when `ownerRepo` identifies the canonical GitHub home of a keel member.
 * Unlike {@link isKeelRepo}, this rejects a same-named fork under another
 * owner, which is necessary when a `gh --repo` target chooses the policy owner.
 */
export function isKeelOwnerRepo(ownerRepo: string): boolean {
  return KEEL_OWNER_REPO_SET.has(ownerRepo.toLowerCase())
}

/**
 * Build the accepted spellings of a repo-scoped bypass: the bare session-wide
 * `basePhrase`, kept as a fallback, plus `<basePhrase>: <target>` for every
 * identifier the operator might reasonably type — each in original AND
 * lowercased form (GitHub slugs are case-insensitive). The non-keel guards
 * share this ONE builder so their phrase grammars can't drift.
 */
export function acceptedScopedBypassPhrases(
  basePhrase: string,
  targets: ReadonlyArray<string | undefined>,
): string[] {
  const forms = new Set<string>()
  for (let i = 0, { length } = targets; i < length; i += 1) {
    const t = targets[i]
    if (t) {
      forms.add(t)
      forms.add(t.toLowerCase())
    }
  }
  const out = [basePhrase]
  for (const form of forms) {
    out.push(`${basePhrase}: ${form}`)
  }
  return out
}
