/**
 * @file Check --all step registry — gh-aw workflow contracts, CLAUDE.md/
 *   .claude segmentation, and the release/publish/doc-freshness surface. One
 *   of three domain-split siblings of check-steps.mts (the others: hooks-
 *   and-docs, paths-and-supply-chain); see that file for the assembled order.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { declaredDocumentationChecks } from '../check/docs-file-references-resolve.mts'
import { REPO_ROOT } from '../paths.mts'
import {
  advisoryReleaseStep,
  advisoryStep,
  releaseStep,
  run,
} from './steps.mts'
import type { CheckStep } from './steps.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

export function buildReleaseAndDocsSteps(): CheckStep[] {
  return [
    () => run('node', ['scripts/vowen/check/hosted-runners-are-pinned.mts']),
    () => run('node', ['scripts/vowen/check/account-inventory-is-wired.mts']),
    () =>
      run('node', [
        'scripts/vowen/check/workflows-have-no-retired-secrets.mts',
      ]),
    // Uncommitted work is abandoned work: a fresh CI checkout that reports a
    // dirty tree means a change never reached origin. Self-skips outside
    // CI/--release, where a dirty tree is the normal mid-session state.
    () => run('node', ['scripts/vowen/check/working-tree-is-clean.mts']),
    // A new export owes a test and a check script.
    () => run('node', ['scripts/vowen/check/features-are-complete.mts']),
    () =>
      run('node', [
        'scripts/vowen/check/classifier-benchmark-catalog-is-valid.mts',
      ]),
    () => run('node', ['scripts/vowen/check/classifier-registry-is-valid.mts']),
    () =>
      run('node', ['scripts/vowen/check/browser-jev-actions-are-bounded.mts']),
    // Training-model gating must respect repo visibility.
    () =>
      run('node', [
        'scripts/vowen/check/training-models-respect-visibility.mts',
      ]),
    // The failover ladder must be ranked by context capacity, and the catalog
    // must carry the windows that ranking reads.
    () =>
      run('node', [
        'scripts/vowen/check/balancer-routing-is-context-aware.mts',
      ]),
    // The FIRST hop must be a paid seat, and the policy that says so must be
    // called: only the failover ladder was ever filtered.
    () =>
      run('node', ['scripts/vowen/check/balancer-primary-rung-is-paid.mts']),
    () => run('node', ['scripts/vowen/check/reader-workloads-are-bounded.mts']),
    // A check nothing runs is not coverage. This is the check that checks them.
    () => run('node', ['scripts/vowen/check/checks-are-wired.mts']),
    () =>
      run('node', [
        'scripts/vowen/check/workflow-full-tests-have-milestone-cadence.mts',
      ]),
    () =>
      run('node', ['scripts/vowen/check/workflow-cache-modes-are-safe.mts']),
    advisoryStep(['scripts/vowen/check/repo-glyphs-are-current.mts']),

    // gh-aw agentic workflows: each `<name>.md` source has a compiled
    // `<name>.lock.yml`, what Actions runs, whose embedded body_hash AND
    // frontmatter_hash match the .md — catches a prompt OR frontmatter edited
    // without `gh aw compile`. Pure node, no gh-aw dependency; vacuous pass
    // with no agentic workflows.
    () => run('node', ['scripts/vowen/check/gh-aw-locks-are-current.mts']),
    // The gh-aw compile surface is CLOSED: every gh-aw-generated file under
    // .github/workflows — compiled locks AND compiler side-emissions like
    // v0.83.2's agentics-maintenance.yml, tracked or untracked — maps to a
    // declared .md source or a SANCTIONED_GHAW_EMISSIONS entry. A bare
    // `gh aw compile` drive-by goes red with the two legal moves named:
    // adopt via allowlist, or delete.
    () => run('node', ['scripts/vowen/check/gh-aw-emissions-are-declared.mts']),
    // gh-aw agentic workflows: any explicit `engine.model` frontmatter pin is a
    // canonical model id (KNOWN_MODELS: pricing registry + AI_TIER). Catches a
    // workflow left on a stale id after the tier moved — the
    // "same role, two model strings" drift the ai-spawns gate can't see.
    () =>
      run('node', [
        'scripts/vowen/check/gh-aw-workflow-models-are-canonical.mts',
      ]),
    // The keel-owned local-agent egress allowlist (.config/vowen/egress-
    // allowlist.json) is a SUBSET of gh-aw's expanded firewall allowDomains — the
    // hosts CI's agent firewall already trusts. One-directional containment (keel
    // ⊆ gh-aw), not byte-equality, so a gh-aw version bump doesn't flap it; fails
    // only when the local allowlist grants a host the CI fence would block (a
    // hole). Vacuous pass where the allowlist or a gh-aw lock is absent.
    () =>
      run('node', ['scripts/vowen/check/fetch-allowlist-is-gh-aw-subset.mts']),
    // The same allowlist's entries carry their own justification: a host with no
    // reason is a standing grant nobody can revoke, since the reason is what a
    // later reader uses to decide whether it is still needed. Scope validity
    // rides along, because an unknown scope silently grants nothing while
    // reading as a grant. No --fix: a reason cannot be machine-written.
    () =>
      run('node', ['scripts/vowen/check/allowlist-entries-are-justified.mts']),
    // CLAUDE.md informativeness audit. Every `###` section in the keel
    // block must anchor to one of: a hook citation
    // (`.claude/hooks/...` reference), a docs link
    // (`[text](docs/...)`), a skill reference
    // (`.claude/skills/.../SKILL.md`), or an explicit
    // `(advisory, no enforcement)` opt-out. CLAUDE.md is load-bearing
    // context for every session; sections without an enforcement
    // anchor tend to rot. Per the Salesforce agentic-engineering
    // article, CLAUDE.md variance is a direct quality driver.
    advisoryStep(['scripts/vowen/check/agent/md/rules-are-informative.mts']),
    // The repo-specific (🏗️) half of CLAUDE.md held to the same bullet-index
    // shape as the cascaded keel block above it. A prose paragraph buries the
    // rule inside sentences, and an over-long bullet is an explanation that
    // belongs in docs/repo/agents.md/<topic>.md — the keel block measured a
    // 286-char median before it was flattened, which is what pushed the file
    // toward its 40 KB cap and started the size-guard trimmer cutting clause
    // tails out of live rules.
    advisoryStep([
      'scripts/vowen/check/agent/md/repo-section-is-a-bullet-index.mts',
    ]),
    // .claude/ segmentation gate. Every entry under
    // .claude/{agents,commands,hooks,skills}/ must live under keel/<name>/
    // when keel-canonical, or repo/<name>/ everything else.
    // Dangling top-level entries shadow the canonical copy and break
    // skill resolution. Past incident (2026-06-01): keel-wide audit found
    // ~200 dangling entries across 10 repos. Auto-fixable with
    // `node scripts/vowen/check/agent/dirs-are-segmented.mts --fix`.
    () => run('node', ['scripts/vowen/check/agent/dirs-are-segmented.mts']),
    // Every keel subagent definition points at the repo's rules. A subagent
    // runs in its OWN context and inherits none of the main session's memory
    // of CLAUDE.md, so an uncited definition produces an actor who learns the
    // conventions one tool-refusal at a time. pr-feedback.md was the real
    // miss on 2026-08-01, and it is the broadest-privileged agent in the
    // keel: it commits, pushes, and comments as the operator. The hooks bind
    // subagents regardless, because they fire at the tool layer for every
    // caller. This is about knowing the rule before spending a turn on it.
    advisoryStep(['scripts/vowen/check/agents-have-rule-citations.mts']),
    // Every file under template/base/universal is classified into exactly one distribution
    // channel (mirror / optional / preset / conditional / expected / carveOut /
    // overrides / native handler) — Assertion A (blocking) fails when a file
    // reaches no member + no release bundle, the silent-drift class that shipped
    // a stale release-github.yml / publish-npm.yml. Assertion B (report-only)
    // flags a present root copy that drifted from its resolved template source.
    // Keel-only in effect (scripts/repo absent → vacuous pass in members).
    () =>
      run('node', [
        'scripts/vowen/check/vowen-controlled-files-are-classified.mts',
      ]),
    // Release-hygiene floor: every publishable package.json (private!==true,
    // has a name) must declare a `files` field. Without it, npm publishes the
    // ENTIRE directory — test fixtures, .claude/ tooling, coverage, secrets.
    // REPORT-ONLY (exits 0, lists findings); flip MODE to 'strict' in the
    // check after clearing the pre-existing backlog.
    () =>
      run('node', [
        'scripts/vowen/check/published-packages-have-files-field.mts',
      ]),
    // Every GitHub artifact reference (releases/download, gh release download,
    // archive/raw URLs) names a full sha with a trailing human label, or a
    // content-addressed ref. REPORT-ONLY until the templated-version backlog
    // is cleared; the strict flip is named in the check's header.
    () =>
      run('node', [
        'scripts/vowen/check/external-refs-carry-sha-and-label.mts',
      ]),
    // Every `<sha> # v<label>` pin still resolves to the sha its tag names.
    // A moved or deleted tag is a supply-chain signal, so it fails LOUD and is
    // never auto-repinned. Network-bound: offline / no `gh` skips loudly, so
    // it rides the release/CI tier and local check --all stays offline.
    releaseStep(['scripts/vowen/check/pinned-labels-match-shas.mts']),
    // Every hand-written container reference names immutable content: a
    // `@sha256:` digest, or a content-addressed tag whose final segment is the
    // content hash. A plain tag is a mutable pointer, so the image audited
    // today can serve different bytes tomorrow while the reference is
    // unchanged. Generated `*.lock.yml` sources are skipped; their refs belong
    // to the gh-aw compiler.
    () =>
      run('node', ['scripts/vowen/check/container-refs-are-digest-pinned.mts']),
    // Every package the repo DECLARES it publishes (release.publishedPackages)
    // is actually publishable and the set carries ONE version. A declared
    // package left `"private": true` is SKIPPED by npm while the release stays
    // green, and an unsynced set makes a loader pin a platform sibling version
    // that was never published.
    () =>
      run('node', [
        'scripts/vowen/check/published-packages-are-release-ready.mts',
      ]),
    // A private package never wears a publishable identity: unscoped,
    // path-derived name at 0.0.0. The repo ROOT is exempt (a versioned private
    // root carries a non-npm channel's release version and is the workspace
    // versionSource), as is anything in release.publishedPackages, which the
    // check above owns.
    () =>
      run('node', [
        'scripts/vowen/check/private-packages-are-unpublishable.mts',
      ]),
    // package.json `files:` allowlist hygiene. Flags publishes that leak
    // dev/test content (overshoot), `files:` entries that match nothing in
    // the publish surface (undershoot), and packages missing the canonical
    // README + LICENSE essentials. Skips workspaces marked
    // `"private": true`. Uses the npm pack file listing (pack, then `--json`)
    // as the source of truth — same logic npm itself uses for publish.
    releaseStep(['scripts/vowen/check/package-files-are-allowlisted.mts']),
    // The SPDX id pinned for each copyleft upstream still matches Keel's
    // license data. Network-bound, so it rides the release/CI tier and the
    // interactive loop stays offline. Offline-safe by contract: no token, no
    // network, or an unresolved purl SKIPS with a loud notice — never a false
    // green, never a connectivity failure. An upstream relicensing is what
    // poisons a derivation months later, so the pin gets a standing watchdog.
    // See docs/vowen/agents.md/copyleft-boundaries.md.
    releaseStep([
      'scripts/vowen/check/copyleft-licenses-are-current.mts',
      '--quiet',
    ]),
    // Detect an `npm publish`-time review hold: since 2026-07-28 npm scans
    // every publish, and a HELD package is live on the registry (installable)
    // while npmjs.com withholds its page with a 403 — a split-brain that
    // reads as "not published" to humans and sent agents chasing phantom
    // causes (@fleet/odai@0.1.0). Report-mode: a hold is npm-side
    // and no commit clears it; the check names the state and the playbook
    // (support ticket; contentPolicy + DISCLOSURE dual-use metadata on future
    // publishes). Network-bound → release/CI tier.
    // See docs/vowen/agents.md/npm-publish-scanning.md.
    releaseStep([
      'scripts/vowen/check/npm-package-page-is-visible.mts',
      '--quiet',
    ]),
    // Every published package carries the keel bot as a maintainer, so no
    // name has a single human as its only owner (bus-factor + lockout risk).
    // The public registry document is the oracle — no npm session, nothing
    // to 401. Report-mode until the initial keel-wide owner sweep lands;
    // the finding's Fix line names the sweep command. Network-bound →
    // release/CI tier.
    releaseStep([
      'scripts/vowen/check/npm-packages-are-bot-co-owned.mts',
      '--quiet',
    ]),
    // No `catalog:` pin resolves to a version npm marks DEPRECATED. The belt to
    // the update tooling's braces: the catalog-drift fixer refuses a deprecated
    // candidate (scripts/vowen/lib/npm-version-policy.mts), and this stops one
    // landing by any other route — a hand edit, a cascade splice, a version the
    // upstream deprecates after the keel pinned it. Network-bound, so it rides
    // the release/CI tier; offline-safe by contract — no registry answer is an
    // UNVERIFIED notice, never a false green and never a connectivity failure.
    releaseStep([
      'scripts/vowen/check/catalog-pins-are-not-deprecated.mts',
      '--quiet',
    ]),
    // Every published package's npm trusted-publisher binding still names the
    // repository that actually publishes it. npm compares repository + workflow
    // + environment as literal strings, so a repo rename breaks the OIDC
    // exchange with a bare 404 while GitHub's redirect keeps every manual
    // spot-check looking correct. Reads each packument, so it rides the
    // release/CI tier.
    releaseStep([
      'scripts/vowen/check/trusted-publishers-match-source.mts',
      '--quiet',
    ]),
    // Pre-publish source gate: every publishable package.json declares
    // publishConfig.access:"public" + provenance:true (and registry-if-set =
    // npmjs) — the source-config preconditions for a public, provenance-attested
    // release under OIDC trusted publishing. Skips `"private": true` workspaces.
    () => run('node', ['scripts/vowen/check/publish-config-is-hardened.mts']),
    // The release gate for the FILES FIELD: packs the package (`pnpm pack`)
    // and inspects the real tarball entry list, failing on keel/claude
    // scaffolding, hidden files, or anything outside the `files` contract —
    // a wrong `files` field publishes silently otherwise. Skips `"private":
    // true` workspaces (never publish).
    releaseStep(['scripts/vowen/check/pack-contents-are-clean.mts']),
    // The release gate for the tarball's BYTES: extracts every text-like
    // entry and scans it for private/internal path shapes, keel-DENIED
    // domains, and credential value shapes — using the same canonical
    // matchers the source-level scanners use. A build step can bake a build
    // machine's home path, an internal host, or a secret into dist output
    // that no source scan sees, and a published tarball is immutable. Skips
    // `"private": true` workspaces (never publish).
    releaseStep(['scripts/vowen/check/pack-bytes-have-no-private-refs.mts']),
    // A published bundled dist must be MAPLESS + UNMINIFIED — Keel ships
    // readable, unobscured code. In scope only when package.json `files`
    // includes "dist" AND a rolldown/rollup config exists; vacuous pass
    // otherwise, and skips cleanly when `dist/` isn't built yet. Report-only
    // member-ci-fires-on-push rollout pattern, until any keel backlog clears.
    releaseStep(['scripts/vowen/check/published-dist-is-readable.mts']),
    // CI validates the bundle in publish-keel-pack.yml after downloading all launcher
    // artifacts. Local release checks retain the build/install round-trip.
    () =>
      getEnvValue('CI')
        ? Promise.resolve({
            label: 'bundle-is-installable.mts',
            ms: 0,
            ok: true,
            output:
              'Bundle round-trip runs after artifact downloads in publish-keel-pack.yml.\n',
            skipped: true,
          })
        : releaseStep(['scripts/vowen/check/bundle-is-installable.mts'])(),
    // No workflow `uses:` ref may name a third-party action (`<owner>/<repo>@<sha>`);
    // every ref must be a local composite (`./.github/actions/...`) or a container
    // image (`docker://...`). The keel replaced its third-party actions with
    // inline ports, and this gate refuses a re-introduction — it cascades and runs
    // in every member, so a member that pulls one back in goes red. Strict; skips
    // cleanly off the release tier / member checkouts / no gh.
    releaseStep(['scripts/vowen/check/third-party-actions-are-absent.mts']),
    // The dep-0 fetcher (bootstrap/vowen.mjs) is a rolldown-inlined build artifact;
    // fail loud if it drifts from its bootstrap/src/* source (rebuild: node
    // scripts/repo/gen/bootstrap.mts). Keel-only — the build script
    // lives in uncascaded scripts/repo/, so a member with no such script vacuous-passes.
    () =>
      getEnvValue('KEEL_CHECK_RELEASE') &&
      existsSync(
        path.join(REPO_ROOT, 'scripts', 'repo', 'gen', 'bootstrap.mts'),
      )
        ? run('node', ['scripts/repo/gen/bootstrap.mts', '--check'])
        : Promise.resolve({
            label: 'gen/bootstrap.mts',
            ms: 0,
            ok: true,
            output: '',
            skipped: !getEnvValue('KEEL_CHECK_RELEASE'),
          }),
    // The keel-pack-distribution untrack set must NEVER contain a CI-critical GitHub
    // path. A thin member git-untracks whatever keelPackOwnedPaths returns; GitHub
    // reads .github/workflows/** + .github/actions/vowen/** from the committed
    // tree BEFORE any fetch could repopulate them, so untracking one breaks CI
    // outright. Proves the shipped fetcher honors isAlwaysTrackedGitHubSurface.
    // Runs per-tree (imports the member's own scripts/repo/bootstrap/vowen.mjs);
    // vacuous pass where that fetcher is absent.
    () =>
      run('node', ['scripts/vowen/check/vowen-pack-ci-files-are-tracked.mts']),
    // The repo-owned side of the same boundary. thin-untracks-are-recoverable
    // asks whether an untracked path can be restored; this asks whether a path
    // should have been untracked at all. `.claude/{agents,commands,hooks,rules,
    // skills}/repo/**` and everything under `.claude/output-styles/` are the
    // member's own work, never bundle payload, so no ignore rule may reach
    // them. An ignored file survives in one working tree and exists in no
    // clone, which is how a written, registered hook came to never dispatch.
    () =>
      run('node', [
        'scripts/vowen/check/repo-owned-claude-paths-are-tracked.mts',
        '--quiet',
      ]),
    // A vi.mock naming a module the code no longer imports stops intercepting
    // and the assertions around it pass against the real path. Measured: the
    // check-new-deps suite mocked the SDK after the hook moved to httpRequest,
    // so its whole malware-blocking path was untested while staying green. A
    // dead mock is worse than a missing one, because it reads as coverage.
    () =>
      run('node', ['scripts/vowen/check/test-mocks-are-live.mts', '--quiet']),
    // An MCP server exposes its REAL tools, never a discover/execute facade.
    // Collapsing looks like a token saving and is not: the client's own tool
    // search already works across every connected server and the models are
    // trained on it, so a per-server dispatcher re-implements that layer where
    // the client cannot see it. Atlassian's Rovo v2 shipped exactly this,
    // replacing ~50 named tools with two. A server that must differ names
    // itself in FACADE_EXEMPTIONS with a written reason.
    () =>
      run('node', [
        'scripts/vowen/check/mcp-servers-expose-named-tools.mts',
        '--quiet',
      ]),
    // The other half of a thin member's CI contract: untracking the payload is
    // only safe if every workflow can FETCH it back. The keel release is
    // private and a workflow's own GITHUB_TOKEN cannot read it, so each keel
    // install/checkout step must pass the payload-token inputs that mint an App
    // token. Omitting them fails at install, before any test runs — and it is
    // invisible until the member goes thin, which is how ultrathink shipped
    // nine unwired workflows and went red on every run for three days.
    () =>
      run('node', [
        'scripts/vowen/check/vowen-pack-workflow-payloads-are-fetchable.mts',
        '--quiet',
      ]),
    // A repo that provisions the on-device model has opted into it. Every
    // layer of the odai path is fail-open and quiet — ready=false, exit 69, a
    // default-false opt-in — so a workflow can download a ~4 GB model, invoke
    // it, and produce nothing on a green run. The capability sat dead
    // keel-wide for exactly that reason: `ai.localAssist` was undefined in
    // every repo while the workflows, the version pin, and the model cache
    // were all in place.
    () =>
      run('node', [
        'scripts/vowen/check/odai-legs-are-switched-on.mts',
        '--quiet',
      ]),
    // Every workflow running a keel setup composite supplies the Keel API
    // token, by step input or job env. Omitting BOTH installs the firewall
    // unauthenticated while the job still reports green — prune-workflow-runs
    // shipped that way, the one workflow where neither form was present.
    () =>
      run('node', [
        'scripts/vowen/check/workflow-installs-have-the-vowen-token.mts',
        '--quiet',
      ]),
    // Every slashed pattern in .config/vowen/.prettierignore must be `**/`-anchored
    // or it silently matches nothing (oxfmt roots the matcher at the ignore file's
    // dir via Gitignore::new). Catches the footgun where a bare `vendor/**` looks
    // right but excludes nothing.
    () =>
      run('node', [
        'scripts/vowen/check/prettierignore-globs-are-anchored.mts',
      ]),
    // The two STATIC ignore surfaces (.config/vowen/.prettierignore + the
    // keel-canonical .gitignore block) can't import GENERATED_GLOBS
    // (scripts/vowen/constants/generated-globs.mts) the way oxlint/vitest do,
    // so this gate asserts each entry has a **/-anchored twin on both — the
    // format/git half of the generated-tree single source of truth.
    () =>
      run('node', ['scripts/vowen/check/generated-globs-are-consistent.mts']),
    // The `@lockstep-mirror` lint/format exemption may only land on a genuine
    // verbatim mirror declared `mirror: true` in the lockstep manifest, and
    // every declared mirror must actually carry the marker + its
    // .prettierignore entry. Forward + reverse gates tie the paste-anywhere
    // escape hatch to the manifest so the exempt set can't grow silently.
    () =>
      run('node', [
        'scripts/vowen/check/lockstep-mirror-markers-are-declared.mts',
      ]),
    // A PENDING release's CHANGELOG entry must be DERIVED from the commits it
    // releases (run `node scripts/vowen/release/bump/run.mts`), never hand-written ahead of the
    // tag. Fires only when package.json is ahead of the last v<semver> tag;
    // regenerates the entry from the commits since that tag and fails on drift.
    // Catches the failure mode that shipped a CHANGELOG entry describing work that
    // landed after its tag. Published versions are historical and not re-checked.
    //
    // RELEASE TIER, like its sibling version-is-not-ahead-of-published below,
    // and for a sharper reason than cost: the release pipeline's preflight runs
    // `check` BEFORE the bump, and only the bump regenerates this entry. As a
    // bare step it gated the one stage that satisfies it, so a release
    // deadlocked the moment any commit landed after its bump — with no way out,
    // since a direct bump.mts is blocked by release-defers-to-script-guard and
    // hand-editing CHANGELOG.md is blocked by this very check. Held to the
    // release tier it still runs where it must: pre-push (`check --all
    // --release`) and CI, both of which see the post-bump tree.
    releaseStep(['scripts/vowen/check/changelog-is-commit-derived.mts']),
    // A PENDING release's package.json version must be at most ONE bump ahead of
    // the registry's latest-published version. A manifest pre-bumped further
    // skips the versions between (package.json pre-bumped to 1.4.3, then the
    // workflow bumped 1.4.3 → 1.4.4, so 1.4.3 was never published). Network read
    // → release-tier; fail-open when no published version / registry unreachable.
    releaseStep(['scripts/vowen/check/version-is-not-ahead-of-published.mts']),
    // The same question asked of the local RECEIPT store: a `release` receipt
    // claiming done must be matched by the tag on origin AND a published,
    // undrafted GitHub release. A receipt is a claim; the two refs are the
    // evidence. When the claim outlives the truth every later resume reports
    // "release already satisfied by a current receipt" and stops looking, which
    // is how 7.0.0 and 7.0.1 shipped tagless. Network reads → release tier;
    // fail-open without gh auth, vacuous without a receipt.
    releaseStep([
      'scripts/vowen/check/release-receipts-match-observable-state.mts',
      '--quiet',
    ]),
    // A multi-crate `cargo workspace` keeps every publishable crate BARE — a
    // `-prerelease` breaks inter-crate `^X.Y.Z` resolution. The hint is OPTIONAL
    // for a single crate (the release bumps from the published version by
    // heuristic; anti-skip is version-is-not-ahead-of-published). No-ops without
    // a Cargo.toml / cargo. Release-tier.
    releaseStep([
      'scripts/vowen/check/multi-crate-cargo-versions-are-bare.mts',
      '--quiet',
    ]),
    // No tracked symlink is self-referential or points at an absolute path
    // inside the repo (a `node_modules → /abs/<repo>/node_modules` self-loop
    // bricked fresh clones keel-wide with ELOOP; git kept it tracked despite
    // .gitignore). Reads the git object's link target so it catches one already
    // committed regardless of how it was staged.
    () => run('node', ['scripts/vowen/check/tracked-symlinks-are-safe.mts']),
    // No README ref ships pinned to the moving `HEAD`. The publish-time pin
    // rewrites own-repo asset refs to the release commit sha; this asserts it
    // REACHES every one, which a pin that silently no-ops cannot self-report
    // (`@fleet/lib@7.0.0` shipped six refs at HEAD that way). Applies
    // the pin and re-reads its output, so it models the packed bytes without
    // packing. Fails open when there is no slug or no README.
    () =>
      run('node', ['scripts/vowen/check/packed-readme-pins-release-refs.mts']),
    // Reminder/guard duplication gate. The keel convention: a `-guard` hook
    // BLOCKS, a `-nudge` hook NUDGES — one surface per concern, never both.
    // Errors when a base name has both `<base>-guard` and `<base>-nudge`
    // an exact same-concern duplicate; advisory-lists 2-segment shared-prefix
    // pairs for a human glance. Past incident (2026-06-03): a prose-antipattern
    // reminder + guard overlapped; resolved by dropping the reminder.
    () =>
      run('node', [
        'scripts/vowen/check/hooks-have-no-guard-nudge-overlap.mts',
        '--quiet',
      ]),
    // Hook name ⟷ blocking behavior: a `-guard` must BLOCK (exitCode=2 /
    // exit(2) / return 2 / decision:'block'), a `-nudge` must only NUDGE.
    // Errors when a `-guard` never blocks (→ should be `-nudge`) or a
    // `-nudge` blocks (→ should be `-guard`).
    advisoryStep([
      'scripts/vowen/check/hook-names-are-accurate.mts',
      '--quiet',
    ]),
    // The cascaded co-located trees (.claude/hooks/vowen, .config/vowen/oxlint-plugin,
    // .git-hooks) ship to members + the release bundle, but the cascaded vitest
    // config EXCLUDES their test dirs — so a keel-only hook/lint-rule/git-hook
    // test there is dead weight no member can run. Those tests live under test/repo/
    // (vitest); this fails if a `*.test.*` reappears in a cascaded tree. See
    // docs/vowen/agents.md/test-layout.md.
    () =>
      run('node', [
        'scripts/vowen/check/cascaded-vowen-trees-have-no-tests.mts',
        '--quiet',
      ]),
    // The RELEASE CASCADE GRAPH's read side: every published keel package's
    // downstream declarations — consumer catalog pins, the keel catalog,
    // keel-registry's manifest.json purl entry — track its registry latest,
    // with lag going red and the owed action named. Registry reads → release
    // tier; sibling-clone/offline gaps skip honestly; keel-only in
    // effect (members have no template/base/universal → vacuous pass). Graph:
    // scripts/vowen/lib/release-cascade.mts.
    advisoryReleaseStep([
      'scripts/vowen/check/cascade-followups-are-settled.mts',
      '--quiet',
    ]),
    // A tracked release manifest records its template provenance as a bare,
    // lowercase 40-hex SHA. Mutable aliases resolve before metadata is written.
    () => run('node', ['scripts/vowen/check/release-pins-are-canonical.mts']),
    // Freshness of the two export-driven doc artifacts, one gate per artifact so
    // a failure names the ONE generator that owns the path — following the
    // remediation can never rewrite the other file. Each generator runs its own
    // `--check`: fail-open where the member did not set the `docs` opt-in or has
    // no export surface, and staleness compared on whitespace-normalized text so
    // a formatter's table alignment is not drift.
    advisoryStep(['scripts/vowen/gen/api-md.mts', '--check', '--quiet']),
    ...declaredDocumentationChecks(REPO_ROOT).map(scriptName =>
      Object.assign(
        async () => {
          const result = await run('pnpm', ['run', scriptName])
          return {
            __proto__: null,
            ...result,
            label: `documentation:${scriptName}`,
          }
        },
        { advisory: true },
      ),
    ),
    // package.json test*-script convention (CLAUDE.md "test-scripts-defer-to-mts"):
    // route through a .mts wrapper, never a raw vitest/jest/mocha/ava/tap
    // binary (the hook/lint-rule tier's `node --test` is exempt). REPORT-ONLY
    // (exits 0) — the keel backlog of raw invocations predates this gate; flip
    // to --strict once it clears.
    () => run('node', ['scripts/vowen/check/test-scripts-are-deferred.mts']),
    // Test files vitest collects must import vitest, not node:test — vitest
    // loads a node:test file, registers nothing, and reports "no tests": a
    // green run with zero coverage. The Edit/Write hook tier cannot see files
    // created via heredoc/patch/cascade; this judges the TREE. Restored
    // 2026-07-28 after a cascade deleted the root-only original (it was never
    // template-first and never registered — this registration is the fix).
    () => run('node', ['scripts/vowen/check/test-files-are-vitest-run.mts']),
    // The sibling half: a declared test/coverage command and the repo's test
    // files must actually MEET. Three exit-0 defects it names — a command whose
    // include globs match nothing (bun-security-scanner's cover leg drives
    // vitest over a `bun test` suite and prints 0.00%), a test file no declared
    // command collects, and a file only an opt-in lane reaches while the
    // `test` / `cover` gate never does. Static: package.json names the runner,
    // the vitest config module supplies the globs.
    () =>
      run('node', ['scripts/vowen/check/test-files-are-runner-collected.mts']),
    // external-tools.json shared entries match the keel copy: the
    // cascade-owned setup actions read this per-repo-owned data file at runtime,
    // so stale copies break CI setup (five repos on 2026-07-08). Compares only
    // SHARED tool names; repo-specific tools pass. Skips cleanly in CI (needs a
    // sibling keel checkout for the reference copy).
    releaseStep([
      'scripts/vowen/check/external-tools-match-vowen.mts',
      '--quiet',
    ]),
    // Release/publish package.json scripts follow the `<target>:<verb>`
    // convention (github:release, npm:publish, cargo:publish, python:publish).
    // Body-driven + enforcing (exit 1) — no keel backlog, so no repo may hide a
    // release/publish under a bare `release`/`publish` name.
    advisoryStep([
      'scripts/vowen/check/release-publish-scripts-are-conventionally-named.mts',
      '--quiet',
    ]),
    // Publish WORKFLOWS follow the `publish-<target>[-variant].yml` filename +
    // `<target>-publish` environment + `id-token: write` OIDC convention. The
    // workflow-file twin of the script-name check above — trusted-publisher
    // config pins the filename, so a live publisher hidden under provenance.yml /
    // publish-npm.yml is real drift. Body-driven; REPORT-ONLY (exit 0) while the
    // keel migrates off the legacy shapes.
    () =>
      run('node', [
        'scripts/vowen/check/publish-workflows-are-conventionally-named.mts',
        '--quiet',
      ]),
    // Publish workflows are STAGED, FAIL-CLOSED, and MARKERS-FIRST: literal
    // npm-family publish lines must be `pnpm stage publish` (the per-package
    // trusted-publisher grants allow stage-only), continue-on-error is
    // forbidden in a publishing workflow, and an in-file v<version> tag /
    // GitHub release is cut BEFORE the first upload so provenance binds real
    // markers. A stage rejected after the markers BURNS the version — the
    // next release is a patch bump, never a reuse. Strict.
    () =>
      run('node', [
        'scripts/vowen/check/publish-workflows-are-staged-fail-closed.mts',
        '--quiet',
      ]),
    // Every publish entry point resolves to the keel script or to a
    // repo-local orchestrator that imports the keel primitives, and the npm
    // UPLOAD invocation itself exists once, in
    // registry/npm/publish-command.mts. Five members shipped identical
    // publish bytes and still published under two different credentials — a
    // second copy of the upload command is a second place provenance and the
    // trusted-publishing auth posture get decided, and it will be the stale
    // one. Orchestration stays repo-local; the upload does not. Strict.
    () =>
      run('node', [
        'scripts/vowen/check/publish-entrypoints-are-vowen-composed.mts',
        '--quiet',
      ]),
    // Every `stage approve` argv names the stage id it promotes. pnpm 12.1
    // turned a bare `pnpm stage approve` into a multi-select over EVERY staged
    // package, so an id-less call publishes entries no gate verified, and a
    // published version cannot be taken back. The promote path already loops
    // one call per verified entry; this keeps the id from quietly going away
    // in a later simplification.
    () =>
      run('node', [
        'scripts/vowen/check/stage-approvals-have-ids.mts',
        '--quiet',
      ]),
    // Every workflow job that runs a version-derivation leg (bump.mts,
    // npm-publish.mts --bump, cargo-publish.mts --bump, npm/publish/run.mts)
    // must check out with the v* tags reachable — `fetch-tags: true`, or a
    // full-history `fetch-depth: 0`. The bump engine anchors on registry-latest
    // PLUS the last reachable tag, so on a never-published repo the tags are the
    // ONLY anchor and a depth-1 tagless checkout derives 0.1.0, then trips the
    // half-applied-bump gate on historical CHANGELOG sections (decmpfs run
    // 30226873755). Dual-root in the keel; absent workflow file is a
    // clean no-op. STRICT (exit 1) — the invariant is one line with keel-wide
    // blast radius.
    () =>
      run('node', [
        'scripts/vowen/check/version-derivation-jobs-have-tags.mts',
        '--quiet',
      ]),
    // A bot workflow that GPG-signs commits MUST use the BARE
    // socket-bot@users.noreply.github.com committer email — the UID on the
    // registered BOT_GPG_PRIVATE_KEY key. The numeric-prefixed form lands
    // Unverified and a "Require commit signing" ruleset rejects the push (it
    // broke the keel release orchestrator's bump push). STRICT (exit 1):
    // a hard push-blocker, not a style nit. The numeric form is for the
    // non-GPG / web-flow path only.
    () =>
      run('node', [
        'scripts/vowen/check/bot-signing-email-matches-key.mts',
        '--quiet',
      ]),
  ]
}
