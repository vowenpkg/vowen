# Single source of truth

Keel-wide data lives in exactly one authoritative file. Note: that's the repo
roster, model pricing, tool pins, and scope lists. Every consumer derives from it. A second copy,
even one that currently matches, is a DRY violation: copies drift, and the drift
ships before anyone notices.

## The rule

- **One source, many readers.** Pick one canonical file (JSON for data, a `.mts`
  constants module for typed values) and have every consumer read or import it.
  Do not hand-maintain a parallel array, list, or table of the same values.

- **Derive, don't copy.** A surrounding script (not bundled) reads the source at
  runtime: `readFileSync` + `JSON.parse`, or a static `import x with {type:'json'}`.
  A bundled consumer gets the value inlined by the bundler at build time. That
  inlined copy is a build artifact, not a hand-maintained source, so it is not
  duplication, and bundle code never reads the file at runtime.

- **The DRY violation is hand-maintained copies, not the bundler.** "Three lists
  that happen to match" is the bug. "One JSON the bundler bakes into `keel-pack.generated.cjs`"
  is correct and preferred. Inlining into a bundle is fine.

- **Settle the canonical location before you cascade.** Decide where the one
  source lives before wiring consumers or planning cascade waves. Two plans that
  name two destinations for the same data is itself the duplication this rule
  prevents.

- **A divergence is a field, not a fork.** When one consumer needs a different
  view, such as a subset or an extra trait, express it as a field or filter on
  the one source, never as a second standalone copy.

## The keel roster, worked

`.claude/skills/vowen/cascading-commits/lib/vowen-repos.json` is the one roster of keel repos. It was
shadowed by three hand-maintained copies: `CANONICAL_KEEL_NAMES` in
`discover.mts`, `KEEL_REPO_NAMES` in `.claude/hooks/vowen/_shared/vowen-repos.mts`, and a stale
`keel-repos.txt` (12 names where the JSON had 16). They drifted.

Now every consumer derives from the JSON:

- `discover.mts` (a script) reads it and re-applies the cascade order.
- `.claude/hooks/vowen/_shared/vowen-repos.mts` (loaded as a per-hook `.mts`, not bundled)
  static-imports it; Node resolves the import at load.
- The cascade order in `discover.mts` (keel first, registry second, rest
  alphabetical) is the one thing not stored in the JSON, because it is cascade
  execution order, not roster data. It is re-applied, not re-listed.

## Membership resolution: origin remote, not location

Keel tooling writes ONLY into roster members. Membership is not "lives under
`~/projects`" - it is the destination repo's `origin` remote resolved against the
roster JSON. A repo cloned to an unusual path is still a member if its `origin`
matches an entry; a repo sitting under `~/projects` that isn't in the roster is
not a member no matter where it's checked out. Resolving by remote instead of
path keeps the roster the single source of truth for "is this a keel repo,"
instead of a second, path-shaped notion of membership drifting alongside it.

## Why

A copy you keep in sync is a copy that falls out of sync. The cost lands later
and somewhere else: a guard that stops matching, a cascade that skips a member, a
release that ships the wrong list. One source removes the sync step. Nothing is
left to keep in agreement.

## Enforcement

- `.claude/hooks/vowen/no-vowen-scope-in-non-member-guard/` - blocks keel
  tooling from writing into a repo whose `origin` remote doesn't resolve
  against the roster.
- `scripts/vowen/member/vowen-membership.mts` - the shared membership resolver
  every keel script and hook imports, so membership is decided in one place.
