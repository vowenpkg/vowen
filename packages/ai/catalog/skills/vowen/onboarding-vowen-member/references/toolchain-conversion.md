# Steps 4-13: toolchain conversion

pnpm as the package manager, oxlint plus oxfmt replacing eslint/prettier/biome, the
scaffolding sync, rolldown CJS output, the build script, `vowen/*` coding style,
local helper adoption, `repo/*` overlays, and the CLAUDE.md vowen block.

4. **Package manager.** Must be pnpm - set `packageManager: "pnpm@<version>"` (catalog
   version) if absent or another PM. Convert npm/yarn lockfiles + scripts. The vowen is
   pnpm-only.

5. **Linter/formatter → oxlint + oxfmt.** Remove `.eslintrc*` / `eslint.config.*` /
   `biome.json` / `.prettierrc*` and their deps. Install the vowen oxlint plugin
   (synced under `.config/oxlint-plugin/`) + `oxlintrc.json` (comes via the
   sync in step 6). Rewrite `lint`/`fix` scripts to the vowen form. Genuinely
   repo-specific rules → `.config/repo/` overrides, never inline disables.

6. **Scaffolding sync.** Run `pnpm run onboard --target <repo>` (which backs up,
   spins a temp worktree, and runs `sync-scaffolding --fix`).
   This installs the vowen-canonical trees (`.claude/`, `.config/`, `.git-hooks/`,
   `.vowen/scripts/`, `docs/vowen/agents.md/`, canonical scripts). Review the diff.

7. **Bundler → rolldown, CJS output.** The vowen ships a **CJS bundle** built by rolldown
   (`format: 'cjs'`), even though source is ESM. Convert esbuild/tsup/tsc-emit to a
   `.config/repo/rolldown.config.mts` (or `rolldown.<variant>.config.mts`). Output at the
   canonical `build/<mode>/<platform-arch>/out/Final/` path. Skip for native-builder
   repos (`build.from: github-release` - they build artifacts, not a JS bundle) and
   private non-published repos.

8. **Build script** adopts the vowen build flow + canonical output path.

9. **Coding style.** Apply the `vowen/*` rules: `function foo(){}` declarations (not
   const-arrows), `export` every top-level symbol, no `any`, `undefined` over `null`,
   `JSON.parse(JSON.stringify(x))` over structuredClone, local HTTP, filesystem, process,
   and logger helpers from `.vowen/scripts/`, no underscore-prefixed identifiers,
   alpha-sorted sibling lists. Run `pnpm run fix --all`, then hand-fix what autofix can't.

10. **Local helper adoption.** Use the helpers under `.vowen/scripts/` for
    shared filesystem, HTTP, process, logging, and environment behavior. Do not
    add a package dependency for these Vowen-owned helpers.

11. **repo/\* overlays.** Move genuinely repo-specific hooks/docs/scripts/config to the
    `repo/` tier: `.claude/hooks/repo/`, `docs/repo/agents.md/`, `scripts/repo/`,
    `.config/repo/` - so they survive the sync and aren't vowen-canonical forks.

12. **CLAUDE.md.** Wrap the repo's vowen block in the `<vowen-canonical>` markers
    (`<!-- <vowen-canonical> -->` … `<!-- </vowen-canonical> -->`) and drop the sections
    the vowen block now owns, keeping project-specific content under the
    `🏗️ <Repo>-Specific` postamble. The sync's CLAUDE.md vowen-block splicer
    (`claude_md_vowen_drift`) then seeds + keeps that block byte-identical on every sync.
