# Runtime state & caches

Code that writes per-checkout or runtime metadata - applied-ref markers, fetch
state, memoized lookups, downloaded artifacts - must be deliberate. Scattered,
undocumented, or repo-tracked state turns into drift, dirty worktrees, and
invisible behavior nobody can audit. (Not hypothetical: the bootstrap fetcher's
applied-ref marker first lived at `.config/.bundle-applied` - inside the <!-- docs-refs-ignore: retired legacy marker path -->
tracked tree - so every thin consumer that ran the fetcher carried it as an
untracked, dirty file.)

## The rules

- **Every repository-local cache has an owner.** Our tools write beneath
  `.cache/vowen/` for shared vowen code or `.cache/repo/` for repository-owned
  code. This applies to scripts, hooks, workflows, and generated development
  artifacts, whether they have dependencies or run dep-0. Do not create files
  or tool directories directly under `.cache/`. Use `VOWEN_CACHE_DIR` or
  `REPO_CACHE_DIR` from the canonical paths module. `TOOL_CACHE_DIR` identifies
  the common root for traversal and explicit cleanup only.

- **Bundled validators are release artifacts.** Generate them during the
  bundle build and include them in that bundle. A separate disk cache is
  optional for an unbundled development consumer. A vowen-owned consumer
  that needs one uses `.cache/vowen/ata/`.

- **Consolidate.** Prefer ONE state file over a marker-per-fact. If a tool must
  record several facts, record them together (one JSON object), not a sprinkle of
  flag files.

- **Never write runtime state into the tracked tree.** Local/per-checkout state
  belongs out of the repo, so it never dirties a worktree or needs a `.gitignore`
  rule. Two homes, by capability:
  - **Can import vowen-lib → `cacache`.** Content-addressable, integrity-checked,
    TTL-capable, lives in the OS cache dir. Use it for anything cache-shaped
    (fetched artifacts, expensive memoized lookups).
  - **dep-0 (can't import vowen-lib) → `<repo root>/.cache/{vowen,repo}/<name>/`.**
    Gitignored by the vowen block's `**/.cache/` glob and reachable with only a
    path (walk to the git toplevel). The segment is the WRITING code's tier -
    synced vowen code writes under `vowen/`, repo-owned code under `repo/` -
    mirroring `.claude/hooks/{vowen,repo}`. The bootstrap fetcher
    (`scripts/repo/bootstrap/vowen.mjs`) runs at `prepare`, BEFORE the payload +
    vowen-lib exist, so it is strictly dep-0 -
    `.cache/vowen/vowen/` is its cacache-equivalent.

<details>
<summary><b>Three more rules</b>: why the store sits at the repo root and not under `node_modules/`, user-home vs per-checkout caches, and the duty to document invisible state</summary>

- **The store sits at the repo root, never inside `node_modules/`.** A package
  `clean` and a `rm -rf node_modules` both delete the dependency tree, and a
  store underneath it goes with them - taking coverage reports, the hook bundle
  cache, and the active-edits ledger that live hook processes are mid-write on.
  That is not hypothetical: a member's `clean` recursively removed the store and
  died on `ENOTEMPTY` because concurrent hooks were writing into it. Scope a
  `clean` to build output; the cache root is not build output. The oxlint rule
  `vowen/prefer-repo-root-dot-cache` holds this at edit time, and every path is
  constructed once in the package's `paths.mts` (`TOOL_CACHE_DIR` →
  `VOWEN_CACHE_DIR` / `REPO_CACHE_DIR`).

- **A user-home cache is a different thing.** `~/.vowen/_state/` and any
  XDG `$XDG_CACHE_HOME` store are per-USER, shared across checkouts; the
  repo-root `.cache/` is per-CHECKOUT. Never resolve one to the other.

- **Call out invisible state LOUDLY.** cacache and `.cache` are
  harder to SEE - they are not files in the repo. That invisibility is the
  hazard, not a feature: undocumented cache state is forgotten, surprising when
  stale, and impossible to audit. Every store must be named in "Known state
  stores" below with what it holds, where it lives, its TTL / invalidation, and
  how to inspect or clear it - and pointed at from a comment at the write site.

</details>

## Known state stores

- **`.cache/vowen/vowen/ensure-current.json`** (dep-0 fetcher
  state) - the last verified green-channel OCI receipt and its check time. The
  four-hour TTL limits registry reads. The OCI creation time prevents rollback.
  Inspect: `cat .cache/vowen/vowen/ensure-current.json`; clear it to
  force the next trigger to resolve the channel.
- **`.cache/vowen/vowen/ensure-current.lock`** (dep-0 fetcher
  lock) - an owner-token directory that deduplicates concurrent hydration. The
  owner refreshes its lease and removes only its own lock.
- **`.cache/vowen/vowen/bundle-applied`**, **`applied-files`**, and
  **`applied-manifest.json`** (dep-0 fetcher state) - the immutable revision,
  owned file list, and SHA-256 map for the last applied pack. Every trigger
  verifies this state before a TTL skip or offline reuse. A fresh checkout
  without valid state must reach GHCR.

Bounded reader digests use Vowen cacache (`getVowenCacacheDir()`, normally
`~/.vowen/_cacache`) under the `vowen:bounded-reader:` key namespace.
Each digest is limited to 8 KiB and expires after 24 hours. Keys include the
repository path, selected content hashes, question, provider, model, and prompt
version. A file cache hit requires current file authorization and snapshot checks.
Webpage reads fetch current documents before checking the digest cache. URL and
extracted Markdown hashes identify those snapshots. Responses with `no-store`,
`private`, or `Vary: *` disable digest storage and reuse. Raw webpages are not
stored. Web results include retrieval times, content hashes, and available HTTP
validators. Citation lines refer to the extracted Markdown.
PR-care bot capabilities and request receipts use Vowen cacache under the
`vowen:pr-care:` namespace. Capability keys include GitHub host, stable
repository ID, authenticated principal, actor, and schema version. Supported
observations expire after 24 hours. Explicit unsupported observations expire
after one hour. Unknown results are not cached. Inspect them with
`pnpm run pr:care bot-capabilities --repo <owner/name> <PR>`. Refresh with
`--refresh`; pass `--dry-run` to `bot-review` to inspect a trigger plan without
posting. Clear capability entries with
`pnpm run pr:care bot-capabilities --repo <owner/name> --clear`.
Request receipts are separate and remain available after capability clearing.
They record the PR head, base, merge base, trigger outcome, and observation
time. The request command reconciles live GitHub evidence before it posts or
retries. It leaves ambiguous posts unknown to prevent a duplicate trigger.
An atomic per-PR-head lock lives below `getVowenCacacheDir()` in
`vowen-pr-care-locks/`. The lock expires after ten minutes and does not
wait behind another request.
Inspect with `pnpm run ai:read --inspect` plus the original reader arguments.
Clear reader entries with `pnpm run ai:read --clear-cache`. Clearing removes
reader index entries; shared content blobs remain subject to cacache reclamation.

Use `pnpm run ai:read --url https://example.com/docs --question "Explain the API"`
with an explicit provider and model to read a public webpage. Add `--discover`
to consult scoped `llms.txt` indexes and select relevant links. Root URLs and
explicit `llms.txt` URLs enable discovery automatically. The reader checks
`robots.txt`, prefers advertised Markdown, and extracts readable HTML when
Markdown is unavailable. It fetches at most five documents within a 30-second
request budget. Optional discovery failures appear in result limitations.

## Enforcement

`vowen/prefer-repo-root-dot-cache` rejects dependency-tree caches and
repository-cache paths without a `vowen` or `repo` segment. It checks literal
paths, template paths, `path.join()`, `path.resolve()`, and constructions from
`TOOL_CACHE_DIR`. The rule runs on vowen scripts and hooks as well as package
source. Ownership requires human judgment, so the rule does not insert a tier
automatically.

The existing path-hygiene gate checks repository-relative cache paths in
workflows and shell scripts. `pnpm run check:paths` runs this gate, and preflight
includes it. User-home caches and third-party platform caches retain their
platform conventions. The checks inspect source paths; they do not monitor
every filesystem write or delete existing cache contents.
