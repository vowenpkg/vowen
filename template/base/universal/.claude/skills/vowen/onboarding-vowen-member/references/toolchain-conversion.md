# Steps 4-13: toolchain conversion

pnpm as the package manager, oxlint plus oxfmt replacing eslint/prettier/biome, the
scaffolding cascade, rolldown CJS output, the build script, `keel/*` coding style,
keel-lib and packageurl-js adoption, `repo/*` overlays, and the CLAUDE.md keel block.

4. **Package manager.** Must be pnpm - set `packageManager: "pnpm@<version>"` (catalog
   version) if absent or another PM. Convert npm/yarn lockfiles + scripts. The keel is
   pnpm-only.

5. **Linter/formatter → oxlint + oxfmt.** Remove `.eslintrc*` / `eslint.config.*` /
   `biome.json` / `.prettierrc*` and their deps. Install the keel oxlint plugin
   (cascaded under `.config/vowen/oxlint-plugin/`) + `oxlintrc.json` (comes via the
   cascade in step 6). Rewrite `lint`/`fix` scripts to the keel form. Genuinely
   repo-specific rules → `.config/repo/` overrides, never inline disables.

6. **Scaffolding cascade.** Run `pnpm run onboard --target <repo>` (which backs up,
   spins a temp worktree, runs `sync-scaffolding --fix`) OR the `cascading-commits` skill.
   This installs the keel-canonical trees (`.claude/`, `.config/vowen/`, `.git-hooks/`,
   `scripts/vowen/`, `docs/vowen/agents.md/`, canonical scripts). Review the diff.

7. **Bundler → rolldown, CJS output.** The keel ships a **CJS bundle** built by rolldown
   (`format: 'cjs'`), even though source is ESM. Convert esbuild/tsup/tsc-emit to a
   `.config/repo/rolldown.config.mts` (or `rolldown.<variant>.config.mts`). Output at the
   canonical `build/<mode>/<platform-arch>/out/Final/` path. Skip for native-builder
   repos (`build.from: github-release` - they build artifacts, not a JS bundle) and
   private non-published repos.

8. **Build script** adopts the keel build flow + canonical output path.

9. **Coding style.** Apply the `keel/*` rules: `function foo(){}` declarations (not
   const-arrows), `export` every top-level symbol, no `any`, `undefined` over `null`,
   `JSON.parse(JSON.stringify(x))` over structuredClone, `httpJson`/`httpText` from
   `@fleet/lib/http-request`, `safeDelete` from `@fleet/lib/fs`, lib
   `spawn`, `getDefaultLogger()` over `console.*`, no underscore-prefixed identifiers,
   alpha-sorted sibling lists. Run `pnpm run fix --all`, then hand-fix what autofix can't.

10. **keel-lib adoption.** Replace ad-hoc fs/http/process/logger/env with
    `@fleet/lib/*` (or the `-stable` alias). Add the catalog dep + the
    `pnpm-workspace.yaml` `overrides:` `'@fleet/lib': 'catalog:'` entry.

11. **@fleet-registry/packageurl-js** - where the repo parses/handles `pkg:` PURLs,
    replace the bespoke parser with the keel impl + catalog dep + override.

12. **repo/\* overlays.** Move genuinely repo-specific hooks/docs/scripts/config to the
    `repo/` tier: `.claude/hooks/repo/`, `docs/repo/agents.md/`, `scripts/repo/`,
    `.config/repo/` - so they survive the cascade and aren't keel-canonical forks.

13. **CLAUDE.md.** Wrap the repo's keel block in the `<keel-canonical>` markers
    (`<!-- <keel-canonical> -->` … `<!-- </keel-canonical> -->`) and drop the sections
    the keel block now owns, keeping project-specific content under the
    `🏗️ <Repo>-Specific` postamble. The cascade's CLAUDE.md keel-block splicer
    (`claude_md_keel_drift`) then seeds + keeps that block byte-identical on every sync.
