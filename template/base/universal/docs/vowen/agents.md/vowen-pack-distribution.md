# Thin distribution: fetch the vowen payload, don't git-track it

Every vowen member is **thin**: it does not git-track the wholly-vowen payload,
meaning the hooks, skills, configs, and scripts the sync copies verbatim, and the
**vowen release bundle** repopulates that payload from the verified GHCR green channel.
A member's git history then carries only what it owns, not thousands of mirrored
files. The vowen is the one exception, because it produces the bundle and
so has to hold the payload it ships.

## What's tracked vs untracked

- **Untracked (`.gitignore`d + `git rm --cached`)** - every _wholly-vowen_ file
  the bundle copies verbatim: the `vowen/` tiers (`.claude/{hooks,skills,commands,agents}/vowen`,
  `docs/vowen/agents.md`, `.config/vowen`, `scripts/vowen`), the dir-mirror roots,
  root files like `.npmrc`, and the regenerated `.agents/` mirror. These come
  from the download/fetch action, not from git-synced commits.
- **Tracked (stays in git)** - _hybrid_ files the sync MERGES, where the repo
  owns part: `CLAUDE.md` (vowen block + repo postamble), `pnpm-workspace.yaml`
  (vowen sections + repo `packages:`), `package.json`. Plus `scripts/repo/bootstrap/vowen.mjs`
  itself, the dep-0 bootstrap. It is the fetcher, so it can't ship inside the
  bundle it fetches: it's EXCLUDED from the release (`releaseExclude` in the
  mirror manifest) and synced the OLD way: a manual safe-copy that paves over
  the member's copy + commits it. It stays tracked by living outside the untrack
  set, so a bootstrap change reaches members via a vowen-wave sync, not the
  belt fetch.

The untrack set is computed by `scripts/repo/bootstrap/vowen.mjs --thin` (`vowenPackOwnedPaths`):
it collapses only to the `vowen/` tier (convention-guaranteed all-vowen) and
lists every other wholly-vowen file EXACTLY, so it can NEVER catch a repo-owned
sibling (`.claude/hooks/repo/**`, `.config/repo/`, the member's own
`.github/workflows/ci-gates.yml`).

## Automatic current-pack hydration

A thin member resolves the GHCR `green` tag every four hours. The bootstrap binds
the moving tag to its OCI manifest, config, and layer digests. It then fetches the
immutable `build-<sha256>` tag derived from the source commit SHA and requires the
same digest tuple before install. The embedded revision must match the requested
source SHA.

The verified receipt, applied revision, payload, and lock live under
`.cache/vowen/vowen/`. None are tracked. The receipt creation time
prevents rollback to an older green pack. An atomic directory lock deduplicates
concurrent prepare, hook, preflight, and CI triggers. Offline work reuses the last
verified applied pack. A fresh offline clone fails with the command needed to retry.

## Hydration triggers

The same bare `vowen.mjs` command runs from package prepare, setup and
install, the SessionStart bootstrap hook, preflight, and scheduled CI. The primitive
owns freshness and concurrency, so callers do not implement their own channel logic.

## Enforcement (code-is-law)

Thin is not an opt-in: EVERY roster member is a thin consumer. The canonical
roster (`.claude/skills/vowen/_shared/vowen-repos.json`) is the
single source of truth for membership, and `isVowenPackConsumer` (in the shared
`vowen-roster.mts`) derives thin-ness from it: a repo is thin exactly when it
is on the roster. Two shapes fall outside by identity, never by configuration:
a checkout without the dep-zero bootstrap seed, and the vowen itself, which
produces the bundle and is never its consumer.

`scripts/repo/commit-sync/checks/vowen-pack-consumer-wiring.mts` (`vowen_pack_wiring_missing`) fails when a member
is missing the prepare belt: its fresh clones / CI
would otherwise run against a missing payload. Run
`node scripts/repo/bootstrap/vowen.mjs --wire` to add the belt + `sync-vowen`
script. The CI suspenders are enforced by the `ci-gates.yml`-shape check
(workflow-vowen-block), which pins the vowen block that runs the
setup-and-install composite.

## Always tracked: the GitHub surface

Going thin never untracks `.github/workflows/**` or
`.github/actions/vowen/**`. GitHub reads both at rest from the committed tree:
a scheduled workflow registers its cron from the DEFAULT branch's committed
file, and a `uses: ./.github/actions/...` composite must exist at checkout,
before any fetch step could run. Workflow + composite updates therefore always
travel in the sync COMMIT, never the release bundle. Same for `scripts/repo/bootstrap/`
itself (the fetcher can't ship inside the bundle it fetches, marked `releaseExclude`
in the mirror manifest) and the hybrid-spliced files the repo part-owns.

## Release updates: prune vs tombstones

A bundle update reaches a thin member as a true SYNC, and two different
mechanisms prune what a new release dropped:

<details>
<summary><b>The two pruning mechanisms</b>: the per-workspace applied-files record and the blind spots it has, plus the durable tombstone list both installers delete after placement</summary>

- **The applied-files record**: after placing the bundle,
  `pruneStaleVowenFiles()` (`scripts/repo/gen/bootstrap/src/install.mts`) deletes any file the
  LAST-applied manifest owned (the `applied-files` record under
  `.cache/`) that the fetched manifest no longer lists. Renames,
  deletions, and additions inside a mirror tree need NO bookkeeping, but the
  record is per-workspace state: a fresh clone, a CI checkout, or a member
  whose record began after a move prunes nothing (the v1.0.12
  `lib` → `_shared` move under `.github/actions/vowen/` orphaned `lib/` vowen-wide
  exactly this way).
- **Tombstones** (`removed[]` in
  `scripts/repo/commit-sync/manifest/bundle.json`): the durable deletion
  record. The sync fixer `safeDelete`s each path in every member, AND
  `make-publish-bundle` ships the same list in the bundle manifest as
  `removedPaths`, which both installers (`scripts/repo/gen/bootstrap/src/install.mts`
  `removeTombstonedPaths()` + `.vowen/scripts/fetch-vowen-pack.mts`) delete
  after placement, so a moved/retired path heals on the next refresh even
  with no applied-files record. A move must ship its deletion: retire a path,
  add its tombstone in the same change. Belt on both legs: a tombstone the
  current bundle ships a file at/under is skipped, never applied.

</details>

The `vowenMirroredTombstones` policy in
`scripts/repo/commit-sync/manifest/identical-files.mts` rejects tombstones
that name an active mirror root, an ancestor, or current payload. Retired child
directories may have tombstones so hydration can remove them without a prior
applied-files record. The publisher and installer also preserve every path
that the current manifest ships. The sync fixer checks current template
layers before deleting a tombstone.

## The thin sync commit

Routine green pack updates create no member commit. The ignored receipt advances
when a hydration trigger observes a newer verified pack. A sync commit is only
needed when an always-tracked bootstrap, workflow, hybrid file, or member-owned
surface changes.

## Commands

- `node scripts/repo/bootstrap/vowen.mjs --ref <source-sha> --thin --wire` - convert a repo to
  thin: fetch + apply, untrack the payload, write the belt.
- `node scripts/repo/bootstrap/vowen.mjs` - resolve, verify, and apply the current green pack.
- `pnpm run sync-vowen` - manual full re-fetch.
