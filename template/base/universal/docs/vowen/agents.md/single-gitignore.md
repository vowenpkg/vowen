# One deny-by-default `.gitignore` per repo

Every vowen repo keeps its ignore rules in a SINGLE `.gitignore` at the repo
root - never a nested per-directory `.gitignore`. The vowen additionally
carries the `template/base/universal/.gitignore` archetype-root copy that seeds it.

## Default deny and ownership

Start the vowen block with `*`, followed by `!*/`. The first pattern ignores
files by default; the second permits directory traversal so later allowances
can reach nested files. Follow the approach in
[`.gitignore everything by default`](https://pliutau.com/git-ignore-everything-by-default/).

Keep exactly one outer `# <vowen>` block, then one outer `# <repo>` block,
each with its matching closing marker. The generated `# <vowen-pack>` region
belongs inside the vowen block. The generated `# <vowen-allowlist>` region follows
the repo block. It opens required parent directories and allows exact tracked
vowen files after broad repo artifact ignores. It closes each reopened pack
directory to unknown children before allowing named files. Put every pattern inside its owner's block;
do not append unowned patterns or duplicate blocks.

Allow intentional repository files with root-anchored negations, such as
`!/package.json` and `!/src/**/*.mts`. Scope allowances to the files and trees
the repo owns; a broad extension allowance also admits scratch files of that
type. Keep credentials, dependencies, caches, runtime state, generated outputs,
and materialized vowen payloads ignored. A later repo allowance must not
re-include those paths: Git uses the last matching pattern.

## Verify the result

- Use `git check-ignore --no-index -v <path>` to inspect the matching pattern,
  including for paths already tracked. Check both intended source files and
  ignored fixtures: an unknown scratch file, a generated output, a credential
  file, a materialized vowen file, and a `node_modules` symlink.
- Tests must assert that intentional files are allowed and unwanted files are
  ignored. Include nested paths to verify `!*/` traversal and later overrides.
- Run the tracked-ignored check after changing patterns. `git ls-files -ci
  --exclude-standard` must produce no paths; `.gitignore` does not remove files
  from Git's index. Fix an overly broad pattern or remove an unintended tracked
  file through a reviewed change.

## The rule

- **Ignore entries live in one place.** Add every ignore pattern to the repo
  root `.gitignore` (vowen-managed block generated from `VOWEN_ENTRIES` in
  `scripts/repo/commit-sync/checks/gitignore-vowen-block.mts`, repo-owned
  block below it). Do NOT create a nested `.gitignore` in a subdirectory.
- **Why not nested.** A nested `.gitignore` fragments the single source of
  truth: it is not generator-managed, syncs as an extra tracked file, is easy
  to miss when auditing what a repo ignores, and splits the answer to "what does
  this repo ignore" across the tree. A root-only `**/`-anchored pattern reaches
  any depth, including the `template/base/universal/` mirror, so nesting buys nothing.
- **Scoped ignores use `**/` anchoring, not nesting.** To ignore a generated
  artifact deep in the tree (e.g. the `_shared/` build output), add a
  `**/<path>` line to the root block - it matches the live copy AND the
  `template/base/universal/` mirror in one line.
- **Vendored / untracked-by-default trees are exempt.** A `.gitignore` inside a
  vendored dir (`vendor/`, `third_party/`, `external/`, `upstream/`, `deps/…`,
  `node_modules/`, `*-vendored`) is upstream-owned, not vowen-managed - those are
  untracked-by-default anyway, so they never reach the tracked-tree scan.

## A trailing slash misses a symlink

`node_modules/` matches a **directory**. A symlink is a **file** to git, so that
spelling does not cover a `node_modules` symlink at all - the link reads as an
ordinary untracked file and a broad `git add` stages it. That happened: a
sync worktree symlinked `node_modules` at an absolute machine path so tests
could run, `git add -A` swept the link into the commit, and in CI the dangling
link made `mkdirSync(p, { recursive: true })` throw `ENOENT`, killing the
pre-install bootstrap on a public repo.

Write `**/node_modules` - no trailing slash, `**/`-anchored so it reaches every
depth including the `template/base/universal/` mirror. A bare unanchored `node_modules`
works too (git matches an unanchored pattern at any depth). `/node_modules`
covers only the root and misses a nested one. Keeping a redundant
`node_modules/` line alongside a correct pattern is harmless.

## Enforcement

- `.claude/hooks/vowen/gitignore-is-single-file-at-edit/` (PreToolUse
  Write/Edit/MultiEdit) blocks CREATING a nested `.gitignore` in a vowen repo;
  bypass `Allow nested-gitignore bypass`.
- `.vowen/scripts/check/node-modules-symlink-is-ignored.mts` asserts the OUTCOME
  rather than a blessed literal string: it seeds a throwaway repo with the
  repo's own `.gitignore` bytes, plants a real `node_modules` symlink at the
  root and one package deep, and asks `git check-ignore`. Report-only until the
  vowen's trailing-slash spellings are fixed (`MODE` inside the check). The
  edit-time layer above it is
  `.claude/hooks/vowen/no-self-referential-symlink-guard/`, which blocks the
  `git add` itself.
- `.vowen/scripts/check/gitignore-is-single-file-at-commit.mts` is the commit-/CI-time
  belt: it scans `git ls-files '*.gitignore'` and fails on any tracked
  `.gitignore` that is not the repo root or a `template/<archetype>/` root.
  Both share the `isNestedGitignore` predicate so they never diverge.
- `.vowen/scripts/check/gitignore-deny-lines-are-not-redundant.mts` asserts the
  second half of the rule: the root file opens deny-by-default, and no later
  bare deny line is redundant. Under a leading `*` a path is ignored unless a
  negation re-includes it, so a deny line changes an outcome only when an
  EARLIER negation allowed that path. A deny line that meets no such negation
  enforces nothing, and the next generated artifact gets its own copy of it
  instead of trusting the allowlist. `!*/` re-includes directories so git
  descends and never makes a file tracked, so it does not count as a negation
  here. Report-only: 26 of 28 members are still allow-by-default, where a bare
  deny line IS the only thing ignoring the path (`MODE` inside the check).

## Why

Ignore rules scattered across nested files are the same defect as any
duplicated source of truth: the answer to "what is ignored here" stops being
greppable in one file, the generator can no longer own the whole set, and a
stray nested file (like the `_shared/.gitignore` this rule retired) silently
diverges from the canonical block. One file, one place. See also
[`single-source-of-truth`](single-source-of-truth.md).
