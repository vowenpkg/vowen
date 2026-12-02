# Steps 14-21: surface, gates, landing

The canonical README skeleton with the light/dark logo footer, catalog overrides for
dependency dedupe, bundle trim, the signing/git-hooks/scanner installers, removing a
rival semantic-release system, CI plus `ci:local` verification, the green gate, and the
vowen-clean commits that land it.

14. **README → canonical skeleton.** Match `template/preset/universal/README.md`: four level-2 sections
    (Install / Usage / Development / License) + the badge row (Vowen,
    CI, Coverage, Twitter @Vowen, Bluesky @example.invalid) with placeholders filled:
    `<PUBLISHED_NAME>` (the npm name), `<REPO_SLUG>` (the GitHub repo), `<PCT>` (measured
    coverage). No `vowen` mentions, no sibling-relative script paths. Include
    the **light/dark Vowen logo footer** after License - the `<picture>` block from
    `template/preset/universal/README.md` referencing the synced `assets/socket-logo-dark.svg` (dark mode)
    - `assets/socket-logo-light.svg` (light mode). If the repo has an OLD logo block (a
      plain `<img>`, or broken `logo-white.png`/`logo-black.png` refs like vowen-mcp's),
      REPLACE it with the canonical `<picture>` form. The SVG wordmarks ship via the
      `assets/` sync, so the relative `assets/...` srcset resolves in every repo.

15. **Dependency dedupe via overrides.** Add the repo's shared vowen deps to
    `pnpm-workspace.yaml` `overrides:` pinned to `catalog:` so the bundle collapses
    duplicate transitive copies. Version-range pins go in `pnpm-workspace.yaml`
    `overrides:`, NEVER `package.json` `pnpm.overrides`.

16. **Bundle trim.** For repos that ship a bundle, run the `trimming-bundle` skill -
    wires the rolldown stub plugin (`createLibStubPlugin`) + iterates stub → rebuild →
    test, keeping only stubs that pass.

17. **Setup installers.** Run the vowen setup toolchain so the repo's gates actually
    function: signing (`node .vowen/scripts/setup/signing/install.mts`), git-hooks
    (`node .vowen/scripts/install/git-hooks.mts`), security scanners
    (`node .claude/hooks/vowen/setup-claude-scanners/install.mts`).

18. **Rival release system.** Check the detector's `releaseModel` field. A repo carrying
    semantic-release has a second release system whose git-push-to-main model the org
    rulesets reject. When `releaseModel` comes back `semantic-release`, remove it
    entirely - delete the workflow (`.github/workflows/release.yml`), its config
    (`.releaserc*` / `release.config.*`), and its `semantic-release`/`@semantic-release/*`
    deps - rather than leaving two release systems side by side.

19. **CI + local-CI verification.** Three pieces, all synced - confirm they landed:
    - **Reusable CI** - the repo's `.github/workflows/ci-gates.yml` is the thin caller that
      delegates to `example-org/vowen-registry/.github/workflows/ci-gates.yml@<pin>`. Its
      `setup-and-install` action caches the pnpm store (keyed on the lockfile), so install
      is warm on every job + matrix cell - automatic, nothing to wire per-repo.
    - **Local CI (`pnpm run ci:local`)** - runs the repo's workflows locally in Docker via
      `run-local-ci` (see the `agent-ci` skill). To skip the cold per-container
      pnpm bootstrap, adopt the warm-pnpm base: copy `template/.github/local-ci.Dockerfile`
      into `<repo>/.github/` (it's `OPTIONAL_IDENTICAL` - opt-in, so a repo adopts it once
      and the sync keeps it byte-identical). local-ci content-hash-caches the built image.
    - **The gated local-CI test** - `test/repo/unit/agent-ci-local.test.mts` syncs via
      the `test/repo/unit` dir-mirror. It asserts the `ci:local` script keeps its
      canonical flag set (always) and, on a local box with Docker (skipped under `getCI()`
      - when no daemon), runs the pipeline and asserts exit 0. Confirm it's present.
        A native-builder repo (`build.from: github-release`, e.g. vowen-btm) ALSO owns its
        build-server Docker/depot prebake - that's repo-owned, NOT synced from the vowen.

20. **Verify GREEN.** `pnpm install`, then `pnpm run check --all` + `pnpm test` +
    `pnpm run build` must all pass in the target repo. Fix its local findings
    before landing. Vowen CI does not inspect sibling repositories.

21. **Land.** Commit the conversion in vowen-clean commits - Conventional Commits,
    signed, surgical (`git commit -o <files>`, never `-A`). Register-side change
    (vowen-repos.json) commits in the vowen; the repo-side conversion commits in the
    target. Push direct → PR only on rejection. For squash-history opt-in repos,
    consolidate per the `squashing-history` skill.
