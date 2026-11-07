# Release bundle vs commit cascade

Keel scaffolding reaches members two ways. The split is deliberate: **the commit
cascade carries only what MUST be version-controlled; everything else rides the
GitHub-release bundle.**

## The two payloads

- **Commit cascade** (`scripts/repo/sync.mts --keel`) - byte-identical files
  _committed_ to every member's git (`IDENTICAL_FILES` + keel dir-mirrors). Keep
  this **minimal**: only files that cannot be delivered via the release, or that
  must live in version control for git/build tooling to work - lockfiles,
  `.gitignore`, `.npmrc`, `.editorconfig`, `.git-hooks/*` dispatchers, tsconfig,
  `.cargo/config.toml`, and the like.
- **GitHub-release bundle** (`scripts/repo/make-publish-bundle.mts`) - a
  downloadable tarball the dep-0 bootstrap fetches + extracts on install. This is
  the **fat** payload: the bulk of the scaffolding, plus regenerable build output
  that has no business in anyone's git history.

Guiding rule: **less in the commit cascade, more in the release.** A file that is
regenerable, large, or per-repo-dynamic belongs in the release (or is rebuilt
locally), never committed to 16 repos.

## Release-only artifacts

Some files sit _inside_ a cascaded dir-mirror but must NOT be committed. They are:

1. listed in `RELEASE_ONLY_DIR_MIRROR_FILES`
   (`scripts/repo/commit-cascade/dir-mirror-skip.mts`) - the shared skip
   predicate drops them from the dir-mirror **check** and **fix**, so the cascade
   never commits or copies them;
2. gitignored keel-wide (the `**/.claude/hooks/vowen/_shared/*.cjs` block in
   the `.gitignore` keel-canonical section) - including the keel's own
   `template/base/universal/` mirror copies;
3. still shipped by `make-publish-bundle` - its raw walk of `template/base/universal`
   includes them (it does NOT apply the cascade skip predicate), so they land in
   the release tarball and the bootstrap extracts them.

The current members of the set are the three rolldown-generated hook bundles -
`keel-pack.generated.cjs` (the plain-require baseline), `keel-pack.excluded.generated.cjs`, and
`keel-pack.snapshot.generated.cjs` - ~11 MB of build output that used to be committed to every
repo. Their loaders **fail open** when a bundle is absent, and
`setup:hook-snapshot` rebuilds all three, so a member that has cascaded but not
yet fetched the release simply runs with inert (not broken) fast-path hooks until
setup or the release fetch lands.

`dogfood` rebuilds all three (`build-hook-bundle` + `build-hook-snapshot`) and
mirrors them onto `template/base/universal` on every run, so the release always packages
fresh bundles even though they are untracked.

## Setup-generated per-repo (not shipped)

A second untracked class is generated locally at setup from a committed source,
so it is neither cascaded nor packaged in the release - the source is enough.

- **AI client configuration and hook aliases** are generated from canonical `.mcp.json`, `.claude/`, and shared adapter code. `scripts/vowen/mcp/config.mts` and `scripts/vowen/gen/harness-adapters.mts` write these outputs during setup after keel-pack installation. Client output paths stay gitignored and untracked, including their copies under `template/`. Edit the shared source and regenerate the aliases.
- **`AGENTS.md`** keeps its existing alias to `CLAUDE.md`. The adapter guard permits this alias. Shared hook logic belongs in `template/base/universal/.claude/hooks/vowen/`, compiles into the keel pack, and reaches each supported client through its generated adapter.

## The enforced boundary

**cascade = TRACKED** (manifest `mirror[]`) vs **release / generated = UNTRACKED**
(gitignored). `manifest-mirrors-are-gitignored`
(`scripts/repo/check/`) fails the gate if any `mirror` entry is gitignored - a
gitignored path cannot be a tracked cascade file. That is the codified guard that
catches a generated/gitignored file (like `.codex/*`) leaking back into the
tracked cascade manifest.

## Generated adapter enforcement

The shared `ai-adapter-source-guard` blocks manual edits and Git staging or commits of generated AI adapter outputs. It permits canonical hook sources, shared adapter implementation, and supported generation commands. Deleting a tracked generated output is permitted so a repository can restore the intended boundary.

The repository check `ai-adapters-are-generated.mts` verifies that generated adapter destinations are ignored and untracked. The check and guard use shared adapter metadata. Add new client destinations to that metadata instead of creating a separate client-specific guard.
