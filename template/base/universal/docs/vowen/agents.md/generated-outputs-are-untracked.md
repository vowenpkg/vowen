# Generated outputs stay untracked

The keel generates a lot - a hook bundle, dispatch tables, an oxlint plugin
bundle, V8 snapshot artifacts. **None of it is committed.** Build outputs are
built or fetched; version control carries only source and a tiny set of dep-0
seeds. Committing a 5 MB bundle to 16 member repos, every revision, is exactly
what this rule prevents.

## The three buckets

| Kind                 | Home                                                         | Tracked?                                    | How members get it                               |
| -------------------- | ------------------------------------------------------------ | ------------------------------------------- | ------------------------------------------------ |
| **Source**           | `template/make/**`, `template/base/universal/**`                       | ✅                                          | canonical, cascaded (or keel-only)         |
| **Generated output** | `_dist/`, the oxlint `.mjs`, dispatch tables, snapshot blobs | ❌ gitignored                               | built locally or fetched from the release bundle |
| **Dep-0 seed**       | `scripts/repo/bootstrap/vowen.mjs`, `.npmrc`                 | ✅ - the ONLY committed generated artifacts | cascaded live seed                               |

## Why the two seeds are the only exception

`keel.mjs` is the bootstrap fetcher - it pulls the release bundle, so nothing
can fetch _it_. `.npmrc` is the registry config `pnpm install` reads before any
postinstall could create it. Both must exist in the tree before any fetch or
generate step runs (chicken-and-egg), so committing them is forced, not an
oversight. Their `template/generated/` staging copies stay gitignored; only the
cascaded live seed is tracked. `.claude/` is not a critical path, so every
generated artifact under it is untracked.

## Enforcement

Two checks, run per-tree in the keel and every member:

- **`ignored-files-are-untracked.mts`** - fails if any _gitignored_ path is
  tracked (`git ls-files -ci`). Catches "ignored yet tracked."
- **`generated-outputs-are-untracked.mts`** - fails if any _build output_ is
  tracked, knowing a path is an output structurally from `paths.mts` (the single
  owner of build-output paths), not from the gitignore patterns. This catches the
  gap the first check cannot: a new output under `_dist/` tracked _before_ it is
  gitignored. `_dist/` is exclusively build output, so any tracked file under it
  is a violation.

The generated set is derived from `paths.mts` (which cascades, so the check runs
in members); the sanctioned seed allowlist is the one hand-maintained list, in
the check. Adding a new build output means adding its pattern to the keel
gitignore block (`gitignore-keel-block.mts`) - never committing it.

## Generated artifact names

Repo-owned generated code and hook metadata use `<name>.generated.<extension>`. Examples include `validators.generated.mts`, `dispatch-manifest.generated.json`, and `keel-pack.snapshot.generated.cjs`. Build bundles belong under `_dist/`; generated source inputs use their declared generator output directory.

The generator and all consumers must use the same canonical path. A rename updates imports, runtime loaders, build configs, ignore rules, artifact manifests, and tests together. Remove the old output after generating its replacement successfully.

Fixed public entrypoints, tool-defined filenames, native executables, and content-addressed snapshot blobs follow their public or runtime contracts.
