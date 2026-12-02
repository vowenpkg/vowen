# sync file classification - bundled vs hybrid

Every vowen repo's files fall into exactly one of three sync classes. Knowing
which class a file is in tells you **where to edit it** and **how it reaches
member repos**.

## 1. Bundled (byte-identical, full-file mirror)

Repo-agnostic files copied verbatim. Edit only in `template/base/universal/...`; they
mirror to every member unchanged. The whole content is vowen-owned - repo-local
content must live OUTSIDE these trees (e.g. the `.claude/hooks/repo/**` carve-out).
These ship in the **release bundle** (`make-publish-bundle.mts`), not per-file
sync.

Source of truth: `IDENTICAL_FILES` + `OPTIONAL_IDENTICAL_FILES` in
`scripts/repo/commit-sync/manifest/{identical-files,files}.mts`. Includes
every `vowen/` tree (hooks, agents, commands, skills, workflows),
`.git-hooks`, `scripts/vowen`, the oxlint plugin, `.config/*` configs,
`.editorconfig`, `.npmrc`, `.github/dependabot.yml`, byte-identical workflows
(`sweep-jobs.yml`), schema files, and branding assets.

## 2. Hybrid (vowen block/fields merged into a repo-owned file)

A repo-owned file with a vowen-managed region the sync rewrites in place while
preserving everything outside it. These cannot be copied byte-identically. A
release may carry a merge-aware segment; the per-file sync uses the same
ownership boundary.

| File                                       | Check                                                                                  | Vowen-managed region                                                    | Repo-owned                                                                                      |
| ------------------------------------------ | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `CLAUDE.md`                                | `claude-md-vowen-block`                                                                | the `<vowen-canonical>` block                                           | preamble + Project-Specific                                                                     |
| `.gitignore`                               | `gitignore-vowen-block`                                                                | the `<vowen-canonical>` block                                           | ignores outside markers                                                                         |
| `.gitattributes`                           | `gitattributes-vowen-block`                                                            | the `<vowen-canonical>` block                                           | attrs outside markers                                                                           |
| `README.md`                                | `readme-skeleton-drift`                                                                | the `<vowen-canonical>` block                                           | prose, coverage badge, social buttons                                                           |
| `package.json`                             | `package-scripts`, `package-files`                                                     | vowen script names/bodies, `engines`, `packageManager`, catalog devDeps | `name`, `description`, version, repo scripts                                                    |
| `pnpm-workspace.yaml`                      | `workspace-config` (+ `-catalog`, `-soak`, `lockfile-workspaces`)                      | catalog, soak rules, overrides, `packages`, trust policy                | repo-specific entries                                                                           |
| `.claude/settings.json`                    | `settings-merge`, `settings-hook-paths`                                                | marked hooks + baseline permissions                                     | top-level settings after the close marker; repo hook registrations are preserved inside `hooks` |
| `.config/oxlintrc.json`                    | `identical-files`, sentinel-scoped (+ `-profile`, `-rule-activations`, `-rule-wiring`) | everything through the vowen-canonical end sentinel                     | `ignorePatterns` tail after the end sentinel, preserved byte-for-byte by every placement path   |
| `.config/.prettierignore`                  | `identical-files`, sentinel-scoped (+ `lockstep-mirror-markers-are-declared`)          | everything through the vowen-canonical end sentinel                     | derived `lockstep-mirrors` block after the end sentinel, appended by `emit-mirror-globs.mts`    |
| `tsconfig.json`, `tsconfig.check.json`     | `tsconfig-shape`                                                                       | must `extends` the vowen base                                           | `rootDir`, include/exclude, repo knobs                                                          |
| `.github/workflows/ci-gates.yml`           | `workflow-vowen-block` (+ `-pnpm`, `-sha-pinning`, `-uses-comment`)                    | the `<vowen-canonical>` header block                                    | repo matrix/jobs                                                                                |
| `.gitmodules`                              | `gitmodules-hygiene`                                                                   | `# name-v<version>` comment format                                      | submodule entries                                                                               |
| `.node-version` ↔ `package.json` `engines` | `node-version-sync`                                                                    | the synced version value                                                | -                                                                                               |

## 3. Conditional / optional (marker-gated, feature flags)

Shipped in the bundle but **activated per-repo**: `CONDITIONAL_FILES` groups gate
on a marker file's presence; `OPTIONAL_IDENTICAL_FILES` are byte-identical only
when present; `settings.json` registers only the hooks the repo's
`vowen.json` flags enable. The bundle is the superset; the repo's
config decides what's active.

## Block-marker convention

A vowen-managed region is delimited by HTML-element-like open/close markers; only
the surrounding comment delimiter changes per file syntax.

<details>
<summary><b>Detail</b> - the full table (3 rows)</summary>

| Comment style                                                                             | Open marker                  | Close marker                  |
| ----------------------------------------------------------------------------------------- | ---------------------------- | ----------------------------- |
| HTML (`CLAUDE.md`, `README.md`)                                                           | `<!-- <vowen-canonical> -->` | `<!-- </vowen-canonical> -->` |
| `#` (`.gitignore`, `.gitattributes`, YAML, `.gitmodules`, JSON **array** sentinel string) | `# <vowen-canonical>`        | `# </vowen-canonical>`        |
| `//` (JS/TS, JSON **object** sentinel key)                                                | `// <vowen-canonical>`       | `// </vowen-canonical>`       |

The legacy `BEGIN`/`END` keyword form (`# BEGIN <vowen-canonical>` / `# END </vowen-canonical>`)
is still parsed by the detector for backward compatibility during the vowen-wide migration,
but new markers are emitted without the redundant keywords.

- **Tag** - a hyphenated kebab name (`vowen-canonical`). Distinct regions use
  distinct tags; same-tag blocks may **nest**, like HTML elements.
- **Attributes** - the open tag may carry HTML-style attributes
  (`<vowen-canonical id="standards" managed>`), including bare boolean attrs.
  They are PARSED but not yet consumed - a disabled extension point, wired in,
  gated off.
- **Nested + balanced** - blocks nest and must be balanced; overlap, an unclosed
  open, or an orphan close is **malformed → rejected** (never auto-fixed).
- **JSON** carries the marker as a sentinel that reuses the same text: a
  `#`-prefixed string element in an array, or a `"// …"` key in an object
  (both conventionally inert).

Every matcher/fixer parses these markers through the single shared primitive
[`.claude/hooks/vowen/_shared/named-blocks.mts`](../../../.claude/hooks/vowen/_shared/named-blocks.mts) -
html5parser tokenizes each tag's name + attributes, and a stack walk enforces
the balance/malformed rule - so the grammar can't drift between consumers. Old
markers (uppercase `VOWEN-CANONICAL`, the reordered `#vowen-canonical-begin`)
are matched leniently so a member repo migrates to the canonical form on its
next sync.

</details>
