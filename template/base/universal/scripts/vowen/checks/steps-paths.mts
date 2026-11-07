import {
  buildDependencyCheckSteps,
  buildTypeCheckSteps,
} from './categories.mts'
/**
 * @file Check --all step registry — path hygiene, lock-step refs, and the
 *   multi-ecosystem soak/dependency/trust-gate supply-chain surface. One of
 *   three domain-split siblings of check-steps.mts (the others: hooks-and-
 *   docs, release-and-docs); see that file for the assembled order.
 */

import {
  advisoryReleaseStep,
  advisoryStep,
  exclusiveReleaseStep,
  releaseStep,
  run,
} from './steps.mts'
import type { CheckStep } from './steps.mts'

export function buildPathsAndSupplyChainSteps(): CheckStep[] {
  return [
    ...buildDependencyCheckSteps(),
    () => run('node', ['scripts/vowen/check/tls-trust-is-enforced.mts']),
    () =>
      run('node', ['scripts/vowen/check/check-success-is-agent-silent.mts']),
    () => run('node', ['scripts/vowen/check/heavy-jobs-are-admitted.mts']),
    () =>
      run('node', ['scripts/vowen/check/worktrees-are-created-in-temp.mts']),
    // The only hook disable is the canonical "Allow <X> bypass" phrase. A
    // KEEL_*_DISABLED env var / disabledEnvVar field / isHookDisabled() call
    // lets a session silently neuter a guard. The edit-time
    // env-kill-switches-are-absent-at-edit blocks NEW ones; this full-scan complement fails
    // the gate if any hook file (index/README/test) still NAMES one — code,
    // comment, message, or doc. Back-catalog sweep: 2026-06-06.
    () =>
      run('node', [
        'scripts/vowen/check/env-kill-switches-are-absent-at-commit.mts',
      ]),
    // No INTERNAL / PRIVATE path (`.claude/plans|reports/…`, `socket-<repo>/.claude/…`,
    // `/Users/<user>/…`, `../socket-<repo>/…`) inside a SOURCE-code comment. The
    // edit-time private-paths-are-absent-at-edit + keel/no-private-path-in-source
    // block NEW ones; this full-scan complement fails the gate if any tracked
    // source file already carries one. Incident: a scaffolding-repo .claude/plans/
    // path leaked into a public napi-rs source comment.
    () =>
      run('node', [
        'scripts/vowen/check/private-paths-are-absent-at-commit.mts',
      ]),
    // The same privacy boundary for an ACCOUNT identity rather than a path: the
    // spend work attributes cost per signed-in account, so neither the raw
    // organization UUID nor the short digest derived from it may reach git. The
    // digest is not a safe stand-in — it is a stable identifier for one
    // organization, so a copy in a fixture or a debug constant commits a private
    // org. The check derives the candidates from this machine's local profile at
    // runtime and scans only tracked files, holding no secret itself.
    () =>
      run('node', [
        'scripts/vowen/check/account-identity-is-not-committed.mts',
      ]),
    // Every `pnpm run <x>` that invokes `node <path>.mts` must resolve to a real
    // file — a renamed/deleted script leaves the package.json entry (and the
    // CANONICAL_SCRIPT_BODIES synthesizer source) dead, failing only when someone
    // runs it. Past incident (2026-06-06): a check rename left doctor:auth
    // pointing at a deleted file and no gate caught it.
    () => run('node', ['scripts/vowen/check/script-paths-resolve.mts']),
    () => run('node', ['scripts/vowen/check/command-groups-are-wired.mts']),
    // `pnpm run format` (oxfmt --write) must converge in ONE invocation on a
    // JSDoc comment oxfmt rewraps non-idempotently: a `- ` list-item marker
    // lands at a line start only on the second pass, so a single --write leaves
    // a file --check then rejects. format.mts loops --write/--check to mask
    // that; this guard fails if the loop is removed and the broken
    // --write-then---check contract returns.
    advisoryStep(['scripts/vowen/check/format-write-is-convergent.mts']),
    // A managed file's relative imports must be managed too. The cascade ships
    // only what a manifest list names, so a managed file importing an unmanaged
    // sibling delivers a module whose import target never arrives. Past incident:
    // the conditional vitest group shipped `.config/repo/vitest.config.mts`
    // without the `./vitest.settings.mts` it imports, and every member's suite
    // died before a single test ran.
    () =>
      run('node', ['scripts/vowen/check/managed-file-imports-are-managed.mts']),
    // The repo ROOT is a namespace too: every tracked root entry is a
    // sanctioned tool-anchored name / tier dir, or carries a documented
    // per-repo allowlist reason (.config/repo/root-files.json). The legacy
    // root bootstrap/ + external-tools.json spread keel-wide exactly because
    // no gate owned the root; this is that gate.
    () => run('node', ['scripts/vowen/check/root-has-no-rogue-entries.mts']),
    // Win32 portability classes (unshelled .cmd spawns, URL .pathname as a
    // filesystem path, hand-rolled platform literals) — each shipped a real
    // windows-only CI failure that failed OPEN (the bump-order pre-release
    // gate silently vanished on windows for the guard's whole life). Ratchets
    // down from the introduction baseline. docs/vowen/agents.md/windows-gotchas.md
    () => run('node', ['scripts/vowen/check/source-is-win32-portable.mts']),
    // First-party TypeScript is .mts, not .ts. Not style: tooling globs are
    // written for the convention, so a straggler can fall outside one and stop
    // being collected while the suite still reports green - which is exactly
    // what keel-packageurl-js carried, one *.fuzz.ts beside a *.fuzz.ts
    // glob. Enumerates through the tracked-set collector, so a vendored or
    // hydrated tree is never this repo's to rename.
    () => run('node', ['scripts/vowen/check/sources-are-mts.mts']),
    // No check ships a burn-down list deferring its own violations: a rule that
    // cannot land clean is one to narrow, or to hold until its backlog is paid.
    () => run('node', ['scripts/vowen/check/no-burn-down-lists.mts']),
    // Failure branches key on an error CODE, then an error TYPE; wording is a
    // marked last resort and never shares a pattern with a code. The npm
    // publish path matched two reworded messages and missed the two codes pnpm
    // actually raises, so a real staged-upload failure printed a wrong guess.
    () =>
      run('node', ['scripts/vowen/check/error-patterns-are-code-keyed.mts']),
    // A dep-0 .mjs that cannot import the lib inlines a faithful errorMessage
    // copy; it never answers keel/prefer-vowen-lib-error-message with a
    // disable, which drifts silently the day the rule tightens.
    () => run('node', ['scripts/vowen/check/dep-zero-errors-are-inlined.mts']),
    // Every template/ file sits in exactly one distribution tier. An unsorted
    // file is one the cascade cannot route, so it reaches either every member
    // or none of them, and which one is not visible from the tree.
    () => run('node', ['scripts/vowen/check/template-tiers-are-segmented.mts']),
    () =>
      run('node', [
        'scripts/vowen/check/authenticated-browser-plane-is-absent.mts',
      ]),
    // Dead-code gate: a keel member is a SIBLING repo, never a keel
    // subdir. A root dir matching a roster member name is a stray scaffold
    // someone left in-tree, a full keel-scaffold copy, that gets swept into
    // cascade commits — fail loud so it's removed, not gitignored.
    () => run('node', ['scripts/vowen/check/member-dirs-are-not-nested.mts']),
    // Sibling stray-dir gate: pnpm reads any dir holding `node_modules/` as a
    // workspace importer, so one sitting above a workspace glob with no
    // package.json beside it takes EVERY `pnpm run <script>` down with
    // ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND. Incident: a keel script anchored its
    // cache at a template/base/universal/** file and wrote template/base/universal/node_modules/.
    () =>
      run('node', [
        'scripts/vowen/check/workspace-importers-have-manifests.mts',
      ]),
    // The other direction of the same problem: a thin member's keel hooks are
    // untracked payload, so installing without the payload hydrated makes pnpm
    // drop their lockfile importers, and the deletion reads as a tidy-up. CI
    // hydrates first and then fails every job with ERR_PNPM_OUTDATED_LOCKFILE.
    // Fired three times across two members before this gate existed.
    () =>
      run('node', ['scripts/vowen/check/payload-importers-are-preserved.mts']),
    // A package's `exports` map and its public file surface must agree: every
    // exports target resolves to a real file (no stale map entry that throws
    // ERR_MODULE_NOT_FOUND for consumers), and every public built file (privacy
    // taxonomy applied — not external/, not _-prefixed) is reachable through some
    // exports entry, no orphaned public module. Complements files[] allowlist
    // hygiene and runtime require-ability; this is the map ↔ files check.
    () => run('node', ['scripts/vowen/check/public-files-are-exported.mts']),
    // Every external-tools.json / bundle-tools.json must match the shared
    // TypeBox schema (scripts/vowen/lib/external-tools-schema.mts). These files
    // pin tool versions + integrities; an unvalidated shape drift surfaces only
    // at runtime as an undefined-at-runtime throw mid-build/install. Past
    // incident: a drifted tool entry left an INLINED_* env var empty and hung a
    // pre-commit test run.
    () => run('node', ['scripts/vowen/check/external-tools-are-valid.mts']),
    // Brand marks under assets/ follow the canonical
    // <repo>-<mark>[-light|-dark].<svg|png> grammar (mark ∈ combomark | favicon |
    // logomark | wordmark). Conditional: a repo with no brand/ dir vacuous-passes;
    // the gate bites the moment marks land, so a stray logo.svg or wrong-repo
    // prefix can't drift the README/asset-dirs references that resolve those names.
    advisoryStep([
      'scripts/vowen/check/brand-assets-are-canonically-named.mts',
    ]),
    // Fail-closed telemetry scan: no dependency or external tool ships a telemetry
    // / analytics SDK (Sentry/PostHog/Segment/Datadog/OTEL-SDK/langfuse/…) that
    // isn't in the reviewed baseline. A dep update or a new tool that ADDS one is
    // caught here and forced through review. Pairs with update.mts (re-checks on
    // every software update) + the per-tool lockdown gates.
    () => run('node', ['scripts/vowen/check/telemetry-deps-are-reviewed.mts']),
    // The universal no-phone-home env (KEEL_ENV) is set in this environment —
    // telemetry + update-notifier opt-outs across npm/pnpm/Claude Code. Deployed
    // by setup:security-tools, dev shell-rc + the reusable CI workflow env.
    () => run('node', ['scripts/vowen/check/telemetry-env-is-disabled.mts']),
    // Any workflow that opts into the no-phone-home env (its top-level `env:`
    // sets ANY KEEL_ENV knob) MUST carry the COMPLETE list — so a new knob
    // added to ci-gates.yml can't silently miss a sibling workflow (release-github.yml).
    () =>
      run('node', [
        'scripts/vowen/check/workflow-envs-have-full-vowen-env.mts',
      ]),
    // Internal GitHub Action / reusable-workflow SHA pins are current w.r.t. their
    // CLOSURE — the pinned unit's own files PLUS its declared `# cascade-data-deps:`
    // (e.g. external-tools.json read via ${GITHUB_ACTION_PATH}/../…). A data-edge
    // change once invalidated a pinned pnpm version with no `uses:` line to catch
    // it, reddening keel CI. No-ops where there are no internal pins (the
    // keel, pure consumers); also fails any escaping read missing a
    // `# cascade-data-deps:` declaration.
    () => run('node', ['scripts/vowen/check/action-pins-are-current.mts']),
    // Every .gitmodules submodule is sparse-checkout'd to its consumed subtree
    // or annotated `# full-checkout: <reason>`. A vendored upstream drags its
    // whole tree into every clone otherwise. Determination is the
    // optimizing-submodules skill; this gate keeps the result from regressing.
    () =>
      run('node', [
        'scripts/vowen/check/submodules-are-sparse-or-annotated.mts',
        '--quiet',
      ]),

    // A submodule reference lives at the repo-root upstream/<name> home and
    // nowhere else; pre-law nests ride the script-owned submoduleRoots
    // ratchet.
    () =>
      run('node', [
        'scripts/vowen/check/submodules-are-rooted-in-upstream.mts',
      ]), // Every top-level `upstream/<name>` reference submodule is shallow
    // single-branch (`shallow = true` + `branch = <ref>`) so a clone pulls only
    // the tracked branch tip, not full history. Complements the sparse gate
    // above, which owns nested subtree-consumed submodules. See
    // docs/vowen/agents.md/upstream-references.md.
    () =>
      run('node', [
        'scripts/vowen/check/upstream-submodules-are-shallow-single-branch.mts',
        '--quiet',
      ]),
    // Keel policy: an `upstream/<name>` reference pins the latest RELEASE TAG
    // (immutable), not a moving branch (`main`/`releases/v6`). Fails unless the
    // branch is a `<major>.<minor>` tag or the block is annotated
    // `# no-release-tag: <reason>`, upstream has no releases. See
    // docs/vowen/agents.md/upstream-references.md.
    () =>
      run('node', [
        'scripts/vowen/check/upstream-submodules-are-release-tagged.mts',
      ]),
    // Keel-canonical check over each repo's repo-local
    // scripts/repo/upstream-contracts.mts: the materialized submodule HEAD
    // matches contract.revision + required paths/fixture exist. No-ops without
    // that file; fail-open when a submodule isn't materialized. The contract is
    // tracked repo DATA and lives under scripts/repo/ (never under the ignored
    // upstream/ tree). See docs/vowen/agents.md/upstream-references.md.
    () =>
      run('node', ['scripts/vowen/check/upstream-contracts-are-current.mts']),
    // The composite → upstream PORT MAP is total (every .github/actions/vowen/*
    // composite declares what it ports — `[]` for a Keel-original), every
    // declared port has a release-tagged + sha256-stamped upstream/ reference
    // block, and `portedAt` equals the pinned tag — so a vendor-actions re-pin
    // without a re-port review goes red. THE lock-step gate for inlined
    // third-party actions. See docs/vowen/agents.md/upstream-references.md.
    () =>
      run('node', ['scripts/vowen/check/action-ports-are-lock-stepped.mts']),
    // Sibling gate on the same pins: an alias tag (`v4`, `main`) that upstream
    // MOVES must not be recorded as if it were immutable, or the recorded pin
    // stops reaching the commit it names.
    () =>
      run('node', [
        'scripts/vowen/check/github-action-aliases-are-not-frozen.mts',
      ]),
    // The canonical GH Actions allowlist (auditing-gha CANONICAL_PATTERNS)
    // matches the template's workflow surface in BOTH directions: every
    // cascaded template/base/universal `uses:` is pattern-covered — GitHub validates
    // selected-actions at plan time, so a miss startup-fails every
    // strict-allowlist repo's scheduled runs with 0 jobs (incident
    // 2026-07-21: gh-aw cascaded actions/create-github-app-token into
    // weekly-update.lock.yml with no canonical pattern) — and every canonical
    // entry has a live consumer, in-template or declared external.
    () =>
      run('node', [
        'scripts/vowen/check/gha-allowlist-matches-template-uses.mts',
      ]),
    // An onboarded workflow must cover its local and external action sources
    // through actions.lock, and every symbolic external ref must project to the
    // exact recorded commit. This check reads local files only.
    () => run('node', ['scripts/vowen/check/workflow-actions-are-locked.mts']),
    // GitHub provenance verification performs network reads. It runs only in
    // the release/CI tier, where the workflow supplies a contents:read token.
    releaseStep([
      'scripts/vowen/check/workflow-actions-lock-provenance-is-verified.mts',
    ]),
    // Belt: no `upstream/` reference is git-tracked as a gitlink — the
    // `.gitmodules` `ref`+`sha256:` is the pin, so a `160000` index entry is a
    // redundant copy. Write-time twin: upstream-gitlinks-are-absent-at-edit. See
    // docs/vowen/agents.md/upstream-references.md.
    () =>
      run('node', [
        'scripts/vowen/check/upstream-gitlinks-are-absent-at-commit.mts',
        '--quiet',
      ]),
    // Belt: every copyleft upstream present as a submodule is a TESTS-ONLY
    // slice — no widened sparse cone, no materialized implementation file, no
    // tracked file citing it as a derivation source. A copyleft project may be
    // run and observed via its own tests; reading its implementation makes the
    // consuming package a derivative work. Write-time twin:
    // no-copyleft-source-read. See docs/vowen/agents.md/copyleft-boundaries.md.
    () =>
      run('node', [
        'scripts/vowen/check/copyleft-slices-are-tests-only.mts',
        '--quiet',
      ]),
    // Belt, superset of the gitlink gate above: no tracked file is matched by
    // .gitignore anywhere in the tree — build output, vendored trees, caches, or
    // a stray nested gitlink. `git ls-files -ci --exclude-standard` is the
    // detector, it honors negations; a hand-authored file under an ignored tree
    // stays tracked via a `!` re-include OUTSIDE the keel-canonical block.
    () =>
      run('node', [
        'scripts/vowen/check/ignored-files-are-untracked.mts',
        '--quiet',
      ]),
    // Companion: no build OUTPUT is tracked (bundle / dispatch tables / oxlint
    // plugin / anything under _dist/). Knows a path is an output structurally
    // from paths.mts, so it catches a new output tracked BEFORE it is gitignored
    // — the gap the ignore-based belt above can't see. Only the dep-0 seeds
    // (keel.mjs, .npmrc) may be committed. See
    // docs/vowen/agents.md/generated-outputs-are-untracked.md.
    () =>
      run('node', [
        'scripts/vowen/check/generated-outputs-are-untracked.mts',
        '--quiet',
      ]),
    // Sibling of the above, one step further out: that one asks whether a build
    // output is TRACKED, this one whether a tool's scratch is PRESENT at all.
    // An untracked dump is invisible to every staged-path scan, which is how a
    // browser-automation snapshot sat at the repo root unnoticed.
    () =>
      run('node', [
        'scripts/vowen/check/stray-artifacts-are-absent.mts',
        '--quiet',
      ]),
    // Companion: `scripts/` splits into exactly the two ownership tiers, and a
    // MEMBER tracks nothing under scripts/vowen/. An entry outside keel/ and
    // repo/ belongs to neither tier, so nobody can say whether the cascade owns
    // it; a tracked keel payload duplicates state the cascade owns and drifts
    // silently. The keel is exempt because it AUTHORS the payload. See
    // docs/vowen/agents.md/keel-pack-distribution.md.
    () =>
      run('node', ['scripts/vowen/check/scripts-are-segmented.mts', '--quiet']),
    // Companion: no handoff / planning doc is tracked. These are TRANSIENT agent
    // work-state, a session's in-flight reasoning, whose one home is the
    // gitignored .claude/plans/ — never source control. Matched by filename
    // suffix (…handoff.<md|txt|…>), so the legit handoff-command-nudge /
    // session-handoff-nudge hook dirs (README/index/package basenames) never
    // trip. Incident: a …-handoff.md landed in the tracked docs tree.
    advisoryStep([
      'scripts/vowen/check/handoff-docs-are-untracked.mts',
      '--quiet',
    ]),
    // Companion: every sparse submodule declares a `verify =` consumer (the
    // command that build-proves the pattern) or `verify = none` (reference-only).
    // A sparse pattern with no declared consumer is unproven — the verify is
    // run separately (heavy: clone + build) via verify-submodule-sparse --run.
    () => run('node', ['scripts/vowen/verify-submodule-sparse.mts', '--check']),
    // researching-recency SKILL.md must quote the engine's output markers
    // verbatim, badge, evidence envelope, footer fences, so the model's
    // pass-through/synthesis instructions match what the engine emits.
    () =>
      run('node', [
        'scripts/vowen/check/researching-recency-contract-is-current.mts',
      ]),
    ...buildTypeCheckSteps(),
    // Path-hygiene check (1 path, 1 reference). Mantra-driven gate;
    // see .claude/skills/path-guard/ + .claude/hooks/vowen/path-guard/.
    () => run('node', ['scripts/vowen/check/paths-are-valid.mts', '--quiet']),
    // A hardcoded Xcode.app git path bypasses `xcode-select`'s active
    // toolchain, forcing Xcode's license gate and background indexer.
    () => run('node', ['scripts/vowen/check/git-path-is-not-hardcoded.mts']),
    // A suppression naming a rule that does not exist is INERT: oxlint ignores
    // an unknown rule in a disable comment rather than complaining, so the rule
    // it was meant to waive keeps firing while the comment says otherwise.
    () => run('node', ['scripts/vowen/check/suppressed-rules-resolve.mts']),
    // Lock-step reference hygiene. Opt-in gate that exits clean when the
    // repo-owned .config/repo/lock-step-refs.json
    // .config/repo/lock-step-refs.json) is absent; for repos that ship
    // cross-language ports (the acorn quadruplet, a repo's mcp/*.cpp),
    // it validates every `Lock-step with <Lang>: <path>` comment resolves
    // to an existing file. Forms documented in
    // docs/vowen/agents.md/parser-comments.md §5–6.
    () =>
      run('node', [
        'scripts/vowen/check/lock-step-refs-resolve.mts',
        '--quiet',
      ]),
    // Lock-step header byte-equality. Same opt-in. Where the path-refs
    // gate above catches stale REFERENCES, this one catches drift in the
    // top-of-file `BEGIN LOCK-STEP HEADER` / `END LOCK-STEP HEADER` block
    // — the intent tripwire across the quadruplet. Spec:
    // docs/vowen/agents.md/parser-comments.md §7.
    advisoryStep([
      'scripts/vowen/check/lock-step-headers-match.mts',
      '--quiet',
    ]),
    // Per-repo keel config vs the keel TypeBox schema. The
    // loader is fail-open by design, hooks must never die on a bad config;
    // this is where drift fails LOUD — bad enum, unknown key, malformed
    // docker.prebake entry. No-op when the repo carries no config.
    () =>
      run('node', [
        'scripts/vowen/check/vowen-config-matches-schema.mts',
      ]),
    // Soak-window parity: the ONE soak value (SOAK_DAYS) must match every
    // surface that can't import it — pnpm-workspace.yaml `minimumReleaseAge`
    // (minutes) and `.npmrc` `min-release-age` (days). taze's config imports
    // SOAK_DAYS directly, so it can't drift; this catches a hand-edited data file.
    () => run('node', ['scripts/vowen/check/soak-time-is-consistent.mts']),
    // Fail-closed Go soak gate: every own go.mod require (bar a GO_SOAK_EXCLUDES
    // entry) must pin a version published >= SOAK_DAYS ago, verified against the
    // GOPROXY publish time. Go has no native min-release-age, so this IS the
    // enforcement — a fresh dep fails the gate. No-op where there's no go.mod.
    () => run('node', ['scripts/vowen/check/go-deps-are-soaked.mts']),
    // Cargo soak-config parity: every repo must carry the canonical
    // .cargo/config.toml (min-publish-age = SOAK_DAYS days, resolver deny) — it
    // cascades unconditionally, so this parity check runs unconditionally too.
    // A repo with an own Cargo.toml must ALSO carry a committed Cargo.lock — the
    // unstable keys are inert on stable cargo, so the lock is the build-time
    // enforcement and the nightly updater is the only thing that moves it.
    () => run('node', ['scripts/vowen/check/cargo-soak-config-is-current.mts']),
    // A repo's vitest tuning lives in the ONE settings file
    // (keel.json `vitest` section), never a standalone
    // .config/repo/vitest.json. The canonical vitest config reads only that
    // section, so a leftover vitest.json is dead config the tests silently
    // ignore — this gate fails loud on the orphan a config consolidation
    // strands when a member's old per-file config is left on disk.
    () =>
      run('node', ['scripts/vowen/check/vitest-config-is-consolidated.mts']),
    // A .claude/settings.json brackets its keel-owned region with the short
    // `// <keel>` key pair. The merger looks that pair up by exact string, so a
    // retired spelling is not a cosmetic drift: hydration finds no region,
    // reports "missing or misordered markers. Nothing written.", and the member
    // stops receiving keel settings while its CI stays green. Scoped to parsed
    // JSON keys — the named-block grammar uses the same word as a block TAG in
    // CLAUDE.md and ignore files, which is a separate family.
    advisoryStep([
      'scripts/vowen/check/agent/settings-vowen-markers-are-short.mts',
    ]),
    // A rendered report lives at reports/<script-name>/index.html with its
    // companion files under assets/, and only the shared helper builds that
    // path. A hand-joined one fails quietly in the worst way: the writer still
    // produces a file, the consumer looking for index.html finds nothing, and
    // the report simply never appears with no error saying why. This is the
    // path-hygiene rule applied to the reports tree: a path is built once.
    () =>
      run('node', ['scripts/vowen/check/report-paths-are-helper-built.mts']),
    // The keel no-phone-home env knobs come from ONE list, emitted into
    // $GITHUB_ENV by the shared setup action's first step. A workflow-level copy
    // is the only way the set drifts, and it already did: OTEL_SDK_DISABLED
    // reached ci-gates.yml and missed release-github.yml for every release it cut.
    // Only workflows whose every job runs setup are held to this; one with a job
    // outside setup has no other source and keeps its own block.
    () =>
      run('node', ['scripts/vowen/check/workflow-env-is-action-supplied.mts']),
    // Nothing reads the keel pack out of a GitHub Release. The pack publishes to
    // GHCR, so that read reaches a channel carrying no pack and returns nothing,
    // which is the worst failure shape: the resolver silently lost its verified
    // SHA, a check passed vacuously, and the operator fetch broke, all while
    // reporting success. A hand sweep for those readers undercounted twice, which
    // is why this is a gate rather than a grep.
    () => run('node', ['scripts/vowen/check/pack-reads-are-registry-only.mts']),
    // Never pin the microarch of a SHIPPED build — a distributed artifact must
    // detect the CPU at run time (portable SIMD = runtime dispatch), not bake in
    // the build machine's ISA and SIGILL on older CPUs. Fails on Rust
    // `-C target-cpu=native` / a baseline `+avx2` target-feature pin and Go
    // GOAMD64 v2/v3/v4 in build config; a local-profiling/bench pin passes when
    // annotated `# microarch-pin: local-profiling | removable: YYYY-MM-DD`.
    () => run('node', ['scripts/vowen/check/build-microarch-is-portable.mts']),
    () =>
      run('node', ['scripts/vowen/check/compiler-builds-have-two-modes.mts']),
    // Fuzz tiers are non-opt-in: every language present in the repo must carry
    // its fuzzing tier (JS/TS fast-check/vitiate, Rust
    // proptest/cargo-fuzz, C++ libFuzzer, Go native fuzz). A repo with no
    // fuzzable boundary opts out via `fuzz.exempt` + `fuzz.reason` in
    // .config/repo/keel.json.
    () => run('node', ['scripts/vowen/check/fuzz-tiers-are-covered.mts']),
    // The fuzz-adjacent checks that never run a fuzzer: annotated `unsafe` in
    // Rust fuzz targets, and a fuzz/Cargo.lock matching the manifest. Held on
    // the per-PR tier deliberately — fuzzing itself moved to a weekly schedule
    // because a wall-clock-budgeted campaign cannot gate a commit, and these
    // two are seconds of static reading, so a broken target should fail the
    // change that introduced it rather than a run a week later. No-op in a repo
    // without fuzz/Cargo.toml.
    () => run('node', ['scripts/vowen/check/fuzz-targets-are-sound.mts']),
    // Brew install pinning: an enrolled repo (repo-root Brewfile present — the
    // opt-in signal; doctor --fix generates it) must keep that Brewfile in sync
    // with its real `.github/` install sites, every tap pin aged >= SOAK_DAYS
    // (one soaked tap SHA soaks every formula in it), and no bare `brew install`
    // outside the pinned-bundle path. No-op without a Brewfile, so an unenrolled
    // member never reddens.
    () => run('node', ['scripts/vowen/check/brew-install-is-pinned.mts']),
    // Soak-exclude date-annotation gate — pairs with
    // .claude/hooks/vowen/soak-exclude-date-guard/. Catches
    // pnpm-workspace.yaml `minimumReleaseAgeExclude` entries that landed
    // via non-Claude paths without the canonical
    // `# published: YYYY-MM-DD | removable: YYYY-MM-DD` annotation.
    () => run('node', ['scripts/vowen/check/soak-excludes-have-dates.mts']),
    // The keel's Rust toolchain pin is single-sourced in rust-toolchain.toml;
    // template/base/universal's copy + RUST_UPDATER_TOOLCHAIN (cargo.mts) are DERIVED. A
    // hand-bump of one without the others reddens here; the cascade --fixes it.
    () =>
      run('node', ['scripts/vowen/check/rust-toolchain-pins-are-synced.mts']),
    // The Rust pair's sanctioned entry points, gated: `cargo fmt --check`
    // against the committed rustfmt.toml, then `cargo clippy -D warnings`.
    // Neither carried an automated check before this — a cargo-capability
    // repo could drift from its own style config or accrue clippy findings
    // with nothing to catch it. Past incident: ultrathink's tree sat 177
    // files out of rustfmt compliance, unnoticed. Release-tier: a
    // full-workspace `cargo fmt` / `cargo clippy` compiles the crate, the
    // same wall-clock long pole as the other cargo-driven gates here, so it
    // rides pre-push/CI rather than the interactive inner loop. Both
    // no-op cleanly (exit 0) in a repo with no Cargo.toml. Keep them in the
    // exclusive pool because rustup may install the pinned nightly on first use.
    Object.assign(
      exclusiveReleaseStep(['scripts/vowen/fmt-rust.mts', '--check']),
      { advisory: true },
    ),
    Object.assign(exclusiveReleaseStep(['scripts/vowen/lint-rust.mts']), {
      advisory: true,
    }),
    // The language-agnostic keel/* doctrine (no-status-emoji,
    // personal-path-placeholders, max-file-lines) enforced across Rust/Go/C++
    // source by one shared scanner — the hybrid half no native linter can express.
    advisoryStep(['scripts/vowen/check/native-sources-are-doctrine-clean.mts']),
    // The keel SIGNS every commit — GitHub rulesets reject an unsigned push,
    // but a spawned tool with no key access commits unsigned SILENTLY. Fail the
    // gate on any unsigned/bad-signed commit ahead of the base; fail-open when
    // the base can't be resolved (offline/shallow CI).
    () => run('node', ['scripts/vowen/check/commits-are-signed.mts']),
    // gh's default repo must resolve to origin. In a fork checkout an
    // unset/misdirected default sends bare gh commands (workflow dispatch,
    // issue/PR queries) to the UPSTREAM PARENT (2026-07-24: publish-npm.yml
    // dispatch 404'd on package-url/packageurl-js — twice). Local-only
    // `git config` reads; fix = `gh repo set-default <origin>`, auto-applied
    // by `doctor --fix` / `pnpm run fix --all`.
    () =>
      run('node', ['scripts/vowen/check/gh-default-repo-matches-origin.mts']),
    // The downstream half of the same contract: a catalog entry that DOES
    // resolve can still name a version the committed pnpm-lock.yaml never
    // locked. The bundle merges its keel-managed workspace keys into
    // pnpm-workspace.yaml at hydrate time, so a thin member's on-disk catalog
    // outruns the lockfile beside it in git and the next --frozen-lockfile
    // install dies — ERR_PNPM_LOCKFILE_CONFIG_MISMATCH on a drifted pin, `no
    // integrity for <pkg>@<ver>` on a moved one. That broke six repos on the
    // thin conversion, and three of the four bad commits were invisible
    // against the committed workspace file alone.
    () =>
      run('node', [
        'scripts/vowen/check/bundle-catalog-pins-are-locked.mts',
        '--quiet',
      ]),
    // A pack script imports the Keel lib ONLY via `-stable`: inside keel-lib
    // the bare specifier self-resolves to its own unbuilt dist/ (ERR_MODULE_NOT_FOUND).
    () => run('node', ['scripts/vowen/check/pack-imports-are-lib-stable.mts']),
    // taze single-registry posture, owner ruling: the fast-npm-meta hosted
    // endpoint is never network-allowed — no tracked file may carry its host
    // (guard/test/patch exempt) — and the taze catalog pin must have its
    // matching patches/taze@<pin>.patch + patchedDependencies entry, so a
    // taze bump without a regenerated single-registry patch goes red.
    () => run('node', ['scripts/vowen/check/taze-is-single-registry.mts']),
    // Every keel/repo CLI entrypoint must FAIL SOFT (use runMain / a .catch),
    // never crash the user with a raw unhandled-rejection stack trace.
    () =>
      run('node', [
        'scripts/vowen/check/entry-script-contracts-are-enforced.mts',
      ]),
    // Every keel/repo CLI entrypoint must SELF-DESCRIBE: runMain(main, meta)
    // so --describe and -h/--help print purpose/usage instead of running the
    // script's side effect.
    // A NEW repo-owned entry script is born with a mirror-named unit test;
    // pre-contract scripts ride the script-owned bornTested ratchet.
    // A hook composes its severity glyph via _shared/verdict.mts (typed
    // 🚨/⚠️/ℹ️/💡, never hand-typed); pre-law hooks ride the typedVerdicts
    // ratchet.
    () => run('node', ['scripts/vowen/check/hook-verdicts-are-typed.mts']),
    // A hook block message keeps the quiet-guards shape: at most 3 content
    // lines, the first naming the hook, one Fix: line, and no spacer element,
    // tutorial, or em-dash. The verbose shape was the keel default long enough
    // that it is what a new hook gets copied from, and a hand sweep of it took
    // 68 files.
    advisoryStep(['scripts/vowen/check/guard-blocks-are-pithy.mts']),
    // Every `ignores`/`exclude`/`globs` array is byte-sorted. These lists grow
    // by append, so unsorted is what happens by default: a reader cannot tell
    // whether a path is already covered without reading all of it, and two
    // sessions appending in different spots conflict over a list that has no
    // semantic order. A list where a later pattern must override an earlier
    // one carries an `order-matters` comment and is skipped.
    advisoryStep(['scripts/vowen/check/glob-lists-are-sorted.mts']),
    // Per-platform tail packages match their naming domain: binaries (bin/
    // payload) use pnpm pack-app triplets (linux-x64, glibc unsuffixed); ABI/
    // NAPI .node addons use napi-rs targets (linux-x64-gnu, ABI explicit). The
    // payload shape decides the domain; a mismatched suffix makes the artifact
    // kind illegible to loaders + allowlists.
    advisoryStep([
      'scripts/vowen/check/platform-tails-match-naming-domain.mts',
    ]),
    // Whole-tree BYTE-size cap (2 MB/file) — catches an accidentally committed
    // binary / data dump / build artifact. Distinct from keel/max-file-lines
    // (per-file LINE count for source). Skips build/cache/vendor dirs.
    advisoryStep(['scripts/vowen/check/tracked-files-are-within-size-cap.mts']),
    // Commit-time twin of fetch-allowlist-is-respected-at-edit: no source line references a host
    // off the public-CDN/registry allowlist (catches a bare CDN domain the
    // edit-time guard's fetch-attached detection misses).
    () =>
      run('node', [
        'scripts/vowen/check/fetch-allowlist-is-respected-at-commit.mts',
      ]),
    // Every derived copy of the host allowlist still equals the hosts[] it comes
    // from — the JSON's pre-v2 allowDomains key and the reader's fail-closed
    // snapshot. Both were hand-maintained and both had drifted.
    () =>
      run('node', [
        'scripts/vowen/check/fetch-allowlist-derived-copies-are-current.mts',
      ]),
    // An exported symbol nothing references. noUnusedLocals cannot see this —
    // an export is reachable from outside the program by definition — so dead
    // helpers, superseded constants and alias-only types accumulate silently.
    // Third layer for the no-pm-exec discipline: the hook blocks a banned run
    // form at Bash time and keel/no-npx-dlx catches the spellings in JS/TS
    // literals, but neither fires on a shell script, a workflow `run:` step or a
    // package.json script. Its own header claimed it was wired here; it was not.
    () =>
      run('node', [
        'scripts/vowen/check/committed-scripts-have-no-fetch-exec.mts',
      ]),
    () => run('node', ['scripts/vowen/check/exports-are-referenced.mts']),
    // A policy enforced twice shares one base and differs only in the suffix
    // saying when it runs. Naming one half `-at-edit` or `-at-commit` makes the
    // other mandatory, so a family cannot half-adopt the convention.
    () => run('node', ['scripts/vowen/check/twin-enforcers-are-paired.mts']),
    // Every SHA-pinned `uses:` in a workflow or composite action carries its
    // `# <label> (YYYY-MM-DD)` staleness stamp. The edit-time twin
    // (workflow-sha-pins-are-stamped-at-edit) is PreToolUse, so it only ever sees an
    // Edit/Write payload — a GENERATED workflow's bytes never travel through a
    // tool call, so no hook is consulted for it and no matcher tightening can
    // change that. Incident: 37 bare `# v9.0.0` pins landed in a `gh aw compile`
    // output and only surfaced when the cascade aborted before its mirror stage,
    // blocking `git push` keel-wide. This gate reads the TRACKED TREE, so it
    // sees generated and hand-written bytes alike, at any depth, across every
    // keel template layer. Generated artifacts (a gh-aw `*.lock.yml`) are
    // exempt via the shared isNeverGated predicate.
    () =>
      run('node', [
        'scripts/vowen/check/workflow-sha-pins-are-stamped-at-commit.mts',
      ]),
    // No block comment closes earlier than its author meant it to. A glob
    // written as a bare star segment inside a docblock IS the closing token, so
    // the block ends mid-sentence and the tail parses as code. The lint rule
    // keel/no-comment-glob-star-slash cannot see this: it walks PARSED
    // comments, and by then the comment already ended at the glob, so nothing is
    // left for a comment visitor to match. Two more layers miss it for their own
    // reasons — a rule cannot run at all on a file whose residue is a syntax
    // error, and `.config/vowen/**` (where the real incident landed) is in the
    // oxlint ignore list. Reading raw bytes ahead of any parse sees all three.
    // Incident: one such glob in vitest.coverage.vowen.config.mts produced
    // `Cannot find name 'src'` plus ten knock-on tsc errors, and zero lint
    // findings. Complements the rule, which owns the BACKSLASH-escaped form.
    // The same list declared in two files drifts: one gains the new entry,
    // the other keeps shipping the old one. Keep this as advisory feedback so
    // collection cleanup does not block keel-pack delivery.
    advisoryStep(['scripts/vowen/check/collections-are-single-sourced.mts']),
    // No source file may point at a loose `.config/<file>.json` — the
    // keel/repo split owns that path.
    () =>
      run('node', [
        'scripts/vowen/check/config-refs-are-segregated-at-commit.mts',
      ]),
    () =>
      run('node', ['scripts/vowen/check/block-comments-are-closed-once.mts']),
    // A delete target composed with path.join collapses onto its base
    // directory the moment the segment is empty, and existsSync says TRUE for
    // a repo root — that is a checkout deleted with its .git. Every composed
    // target goes through the root refusal in fs/strict.mts.
    () =>
      run('node', ['scripts/vowen/check/safe-delete-targets-are-guarded.mts']),
    // Commit-time twin of denied-domain-reference-guard: no tracked file may
    // reference a keel-DENIED domain or filename IOC (single source:
    // .claude/hooks/vowen/_shared/denied-domains.mts), and no gh-aw
    // allowDomains / fetch-allowlist grant may cover one, wildcard-aware.
    // Exempt, narrowly: the denylist surfaces, their tests, CHANGELOGs, and
    // marked IOC-citation docs under docs/; egress surfaces are never exempt.
    () => run('node', ['scripts/vowen/check/denied-domains-are-absent.mts']),
    // Commit-time twin of package-manager-auto-update-is-disabled-at-edit: every installed
    // package manager has auto-update disabled, no silent self-bump.
    () =>
      run('node', [
        'scripts/vowen/check/package-manager-auto-update-is-disabled-at-commit.mts',
      ]),
    // No _shared/ module shared across keel trees has been re-forked (drift in a
    // cross-tree shared helper). The commit-time gate behind the DRY invariant.
    () => run('node', ['scripts/vowen/check/scanner-parity.mts']),
    // Supply-chain trust-gate floors + the pnpm trust-expansion opt-out, for
    // the non-Claude edit path. Mirrors the trust-downgrade-guard +
    // npmrc-trust-optout-guard hooks (shared detection via
    // _shared/{trust-gates,npmrc-trust}.mts): asserts pnpm-workspace.yaml keeps
    // minimumReleaseAge >= 10080 / trustPolicy: no-downgrade / blockExoticSubdeps:
    // true, and that no tracked script/workflow/.npmrc sets
    // PNPM_CONFIG_NPMRC_AUTH_FILE / a repo-local NPM_CONFIG_USERCONFIG or a
    // `${ENV}` beside an auth/registry key.
    () => run('node', ['scripts/vowen/check/trust-gates-are-not-weakened.mts']),
    // Homebrew supply-chain posture (macOS). Asserts brew >= 6.0.0 with
    // tap-trust + cask-SHA enforcement; `absent`, no brew, is a pass — CI
    // runners lack brew. Shares detection with the brew-supply-chain-is-hardened-at-edit
    // hook + setup:security-tools via _shared/brew-supply-chain.mts.
    () =>
      run('node', [
        'scripts/vowen/check/brew-supply-chain-is-hardened-at-commit.mts',
      ]),
    // Workstation SFW CA health is a setup diagnostic, not a release gate.
    // CI provisions its own wrapper and persistent CA through setup.
    advisoryReleaseStep(['scripts/vowen/check/sfw-ca-env-is-wired.mts']),
    // Sparkle GUI-app auto-update OFF (macOS). Asserts apps that self-update via
    // Sparkle (e.g. OrbStack, bundle dev.kdrag0n.MacVirt) have SUEnableAutomatic-
    // Checks + SUAutomaticallyUpdate set false; `absent` (not installed / not
    // macOS) is a pass. Shares detection with setup-security-tools via
    // _shared/sparkle-auto-update.mts. No guard twin — a GUI app self-updates
    // with no Bash invocation to gate, so persist + audit are the surfaces.
    () =>
      run('node', ['scripts/vowen/check/sparkle-auto-update-is-disabled.mts']),
    // Every keel-managed tool resolved on PATH (pnpm vs engines.pnpm, uv vs its
    // external-tools pin) is at or above its pinned floor. A stray older binary
    // winning PATH resolution — a Homebrew uv, a corepack pnpm — silently breaks
    // the cascade (a sub-engines.pnpm pnpm churns the catalog against an
    // un-refreshable lockfile). Skips absent tools; fails loud on below-floor.
    () =>
      run('node', ['scripts/vowen/check/path-tools-are-at-pinned-version.mts']),
    // A `pnpm` shim can select a different `node` for `pnpm exec` than the
    // keel process. Catch that runtime split before it changes test semantics.
    () =>
      run('node', [
        'scripts/vowen/check/package-manager-node-is-continuous.mts',
      ]),
    // A member's build tsconfig names the ambient type packages its source is
    // written against - `chrome` for a browser extension, `vscode` for an
    // editor plugin. When the keel type gate carries a different `types` list
    // it compiles that source with the domain's globals missing and reports
    // every API call as `Cannot find name`. Observed live: a gate running
    // ["node", "vitest"] produced 105 `Cannot find name 'chrome'` errors while
    // measuring a language the source is not written in.
    () => run('node', ['scripts/vowen/check/type-gate-sees-build-types.mts']),
  ]
}
