import { buildHookCheckSteps } from './categories.mts'
/**
 * @file Check --all step registry — hooks, dispatch, docs, GitHub App
 *   tokens, skills, AI-routing, and naming/rename hygiene. One of three
 *   domain-split siblings of check-steps.mts (the others: paths-and-supply-
 *   chain, release-and-docs); see that file for the assembled order.
 */

import {
  advisoryReleaseStep,
  advisoryStep,
  releaseStep,
  run,
} from './steps.mts'
import type { CheckStep } from './steps.mts'

export const meta = {
  describe: 'Check --all step registry for hooks, dispatch, docs, tokens, skills, and AI-routing.',
  help: 'Imported by check-steps.mts; exports buildHookAndDocSteps().',
  json: false,
} as const

export function buildHookAndDocSteps(forwardedArgs: string[]): CheckStep[] {
  return [
    ...buildHookCheckSteps(),
    () =>
      run('node', ['.vowen/scripts/check/repository-paths-are-contained.mts']),
    // The vowen inlines its checkout as a bootstrap git-fetch step, so a
    // third-party checkout action must not reappear.
    () => run('node', ['.vowen/scripts/check/actions-checkout-is-absent.mts']),

    // Lint and formatting run in the separate quality workflow. A local
    // release-tier check can still provide this feedback without blocking.
    advisoryReleaseStep(['.vowen/scripts/lint.mts', ...forwardedArgs]),
    // Verify the vowen/ oxlint plugin actually LOADS + registers every rule. A
    // broken plugin import disables every vowen/ rule; oxlint only warns on
    // stderr, gating varies by version, and never checks the rule COUNT. This
    // gate asserts both explicitly and fails closed. No-op in repos with no
    // plugin.
    () => run('node', ['.vowen/scripts/check/oxlint-plugin-loads.mts']),
    // Vowen uses oxlint + oxfmt ONLY. Fail on a tracked foreign linter/formatter
    // config (biome/eslint/prettier/dprint) or a package.json declaring one as a
    // dep — the committed-state gate paired with the edit-time
    // no-other-linters-guard hook. Vendored upstream (upstream/, vendor/, *-upstream)
    // is exempt; we never touch upstream tooling.
    () =>
      run('node', ['.vowen/scripts/check/linters-are-oxlint-oxfmt-only.mts']),
    // Validate sgconfig.yml and declared ast-grep rules, utilities, and tests
    // when ast-grep scaffolding is present in the repository.
    () => run('node', ['.vowen/scripts/check/ast-grep-config-is-valid.mts']),
    // CLAUDE.md doc integrity: every cited hook + vowen/ rule must exist (catches
    // stale citations after a rename/removal — the reverse of new-hook-claude-md-guard).
    advisoryStep(['.vowen/scripts/check/agent/md/citations-resolve.mts']),
    // Code-is-law coverage: every 🚨 (hard-discipline) rule in the CLAUDE.md vowen
    // block and in docs/vowen/agents.md/*.md must resolve to an EXECUTABLE enforcer
    // (a hook with index/install.mts, a vowen/ or typescript/ lint rule, or a
    // scripts/{vowen,repo}/*.mts), directly or via the detail surface it links.
    // Where agent/md-rules-are-informative accepts a docs link ALONE as an anchor,
    // this fails a hard rule with no code behind it (the policy-on-paper state the
    // Code-is-law rule forbids). Granularity is the 🚨 paragraph, so a multi-rule
    // section passes only when EVERY hard rule resolves. A rule that genuinely
    // can't be coded carries an inline `<!-- enforcement: <category> reason -->`
    // opt-out.
    advisoryStep(['.vowen/scripts/check/agent/md/rules-are-enforced.mts']),
    // Code-is-law: vowen CONVENTION guards (formatter/linter/tooling/code-style)
    // must consult the isVowenTarget detector so they no-op outside a vowen repo;
    // universal-safety guards must NOT. Locks the bidirectional CONVENTION_GUARDS
    // ⟺ isVowenTarget invariant so a threaded guard can't silently un-thread and a
    // new consumer can't lighten itself without being registered.
    () =>
      run('node', [
        '.vowen/scripts/check/convention-guards-consult-vowen-context.mts',
      ]),
    // Report-only (exits 0): surfaces feedback/project memories that lack an
    // `enforcement:` disposition when a local memory store exists; skips clean
    // in CI. See memory→code-is-law (#240).
    () =>
      run('node', ['.vowen/scripts/check/memories-are-codified-at-commit.mts']),
    // Global Claude config stays hardened (copyOnSelect: false → no TUI OSC-52
    // clipboard banner). setup/claude/run.mts sets it; this catches drift.
    () => run('node', ['.vowen/scripts/check/agent/config-is-hardened.mts']),
    // The repo Claude settings carry every VOWEN_ENV no-phone-home knob. The
    // shell-rc bridge and the CI workflow env DERIVE from that list;
    // settings.json is static JSON, so it is the one surface that drifts when
    // a knob is added. Its `env` block covers the session and every tool the
    // session spawns.
    () =>
      run('node', [
        '.vowen/scripts/check/agent/settings-env-matches-vowen-env.mts',
      ]),
    // Least-privilege GitHub App tokens: every app-token minter step must carry
    // a scoped (non-blank) PERMISSIONS env, never blanket installation
    // permissions. Vowen enforcement of the zizmor `github-app` audit so it holds
    // even where zizmor soft-skips, no upstream binary for the platform.
    () => run('node', ['.vowen/scripts/check/app-tokens-are-scoped.mts']),
    // .github/actions/ segmentation: only the vowen/ (sync-owned) + repo/
    // (host-owned) tiers — a flat action dir sits outside both ownership tiers
    // the sync's tombstones prune the historical flat locations. Same
    // vowen/repo split as .claude/hooks/ and the oxlint plugin.
    () => run('node', ['.vowen/scripts/check/actions-are-segmented.mts']),
    // Native (rust/go/c++) unit tests run network-off: a workflow that runs
    // `cargo test` / `go test` / ctest must gate the run through the run-offline
    // action, loopback-only netns — the compiled-language nock equivalent.
    () =>
      run('node', ['.vowen/scripts/check/native-tests-are-network-off.mts']),
    // Test isolation: a test that spawns a process must point the child at an
    // isolation sandbox — probes included, since a `pnpm --version` against a
    // corepack shim downloads the whole package manager — and must not wipe
    // the cache variables it just set. Report-only; the ordering half is
    // blocked at edit time by test-env-scrub-order-guard.
    () => run('node', ['.vowen/scripts/check/test-spawns-are-isolated.mts']),
    // Single-source for the co-located app-token minter: every action dir's
    // mint-app-installation-token.mjs copy must be byte-identical (the inlined
    // form of single-source-of-truth — a drifted copy mints with stale logic).
    () =>
      run('node', ['.vowen/scripts/check/app-token-minters-are-identical.mts']),
    // Edit-one-edit-all for the inline git-fetch bootstrap: the checkout
    // composite plus the two first-step workflow copies (release-reconcile,
    // prune-workflow-runs) can't share code — a job's first step runs before
    // any checkout exists — so this gate holds the tri-plicated block in
    // lock-step by its stable markers instead.
    () =>
      run('node', [
        '.vowen/scripts/check/git-fetch-bootstraps-are-lock-stepped.mts',
      ]),
    // Structural floor: every skill dir is a well-formed skill — has a SKILL.md
    // with frontmatter whose name matches the dir + a description. Catches a
    // half-built skill (engine/test, no SKILL.md) that the mirror + citation
    // gates would otherwise trip on later.
    advisoryStep(['.vowen/scripts/check/skills-are-well-formed.mts']),
    // Same structural floor as skills, for the two other frontmatter-loaded
    // artifact kinds: an agent is selected by its `name`, an output style by
    // its own `name`, so a missing/mismatched name or description leaves one
    // unusable or unpickable.
    advisoryStep(['.vowen/scripts/check/agents-are-well-formed.mts']),
    advisoryStep(['.vowen/scripts/check/output-styles-are-well-formed.mts']),
    () => run('node', ['.vowen/scripts/check/skill-system-is-coherent.mts']),
    // The interface-design authority and its four companions form one routing
    // cluster. Require reciprocal direct links so no skill becomes an orphaned
    // prompt island after a rename or a future companion is added.
    advisoryStep([
      '.vowen/scripts/check/design-skill-cluster-is-connected.mts',
    ]),
    // Cost routing: every mutating (fix) skill must declare a model: tier so
    // mechanical work runs cheap. See docs/vowen/agents.md/skill-model-routing.md.
    advisoryStep(['.vowen/scripts/check/mutating-skills-have-model.mts']),
    // Every catalog skill and agent pins BOTH canonical model: and paired effort:
    // so no skill/agent silently inherits Opus 5 or default effort.
    advisoryStep([
      '.vowen/scripts/check/catalog-assets-have-model-and-effort.mts',
    ]),
    // No AI_HANDLED_RULES entry may duplicate a deterministic Oxlint autofixer
    // or ast-grep fix rule without an explicit partial-residue justification.
    advisoryStep([
      '.vowen/scripts/check/ai-handled-rules-are-not-autofixable.mts',
    ]),
    // File-doc headers carrying markdown must be plain `/* */` blocks, not `/**`
    // JSDoc — oxfmt's JSDoc reflow drops markdown content on `format`.
    advisoryReleaseStep([
      '.vowen/scripts/check/markdown-doc-headers-are-plain.mts',
    ]),
    // Prose in tracked markdown must not tuck an explanatory clause into a
    // parenthetical appositive aside. Rewrite with a comma or a colon; the
    // em-dash is no longer a legal rewrite, its own gate flags every one.
    advisoryReleaseStep([
      '.vowen/scripts/check/prose-parenthetical-asides-are-absent.mts',
    ]),
    // Prose in tracked markdown carries NO em-dash, not merely no chain. One
    // dash on an outbound GitHub surface already reads as an agent tell.
    // Gate-time twin of the anti-prose-guard em-dash pattern. The corpus is
    // clean, so every tracked markdown file gates and one dash fails the run.
    advisoryReleaseStep([
      '.vowen/scripts/check/prose-em-dashes-are-absent.mts',
    ]),
    () =>
      run('node', ['.vowen/scripts/check/jev-review-policy-is-enforced.mts']),
    () =>
      run('node', [
        '.vowen/scripts/check/comment-review-policy-is-enforced.mts',
      ]),
    advisoryReleaseStep([
      '.vowen/scripts/check/prose-semantic-boundary-is-safe.mts',
    ]),
    // Fixture names in test source are fake but descriptive (`example.js`,
    // `/path/to/example`, `@example/module` — the @example npm scope is
    // empty), never single-letter placeholders. The corpus is clean, so every
    // tracked test file gates and one finding fails the run.
    advisoryStep(['.vowen/scripts/check/fixture-names-are-descriptive.mts']),
    // A fixture names a FICTIONAL person (octocat, example-user), never the
    // checkout's own git identity. What counts as real is derived at run time
    // rather than committed, because a list of real logins in the tree is the
    // leak the rule exists to stop. The corpus is clean, so every tracked test
    // file gates and one finding fails the run.
    () =>
      run('node', ['.vowen/scripts/check/test-identities-are-fictional.mts']),
    // A credential-shaped literal in a fixture is a sanctioned placeholder: a
    // counting-up run, a repeated unit, or a marker word. It has to read as
    // fake to a person AND to GitHub's secret scanning, which the vowen cannot
    // allowlist. Reuses the one secret catalog, so a finding here means what a
    // secret-content-guard block means.
    () =>
      run('node', [
        '.vowen/scripts/check/test-credentials-are-safe-placeholders.mts',
      ]),
    // An `@capability` header places a hook in a conditional layer, never
    // template/base/universal — the bundle walks base with no capability filter and
    // would ship the hook to every member. Member repos skip silently.
    () =>
      run('node', [
        '.vowen/scripts/check/capability-hooks-are-conditional-only.mts',
      ]),

    // A human-gate lane A must be pasteable as-is: a `! <cmd>` that runs in
    // the session so its output is readable, with no working-directory
    // assumption. A lane the operator edits, or runs in their own terminal, is
    // a gate that strands the agent.
    () =>
      run('node', ['.vowen/scripts/check/human-gate-lanes-are-runnable.mts']),
    // The vowen writes instructions to itself in HTML comments and separately
    // hunts HTML comments as prompt-injection bait. This is what keeps the two
    // systems from colliding: every sanctioned marker must read as inert to
    // the directive scanner.
    () =>
      run('node', [
        '.vowen/scripts/check/comment-markers-are-honeypot-inert.mts',
      ]),
    // A `pnpm run <script> -- --flag` invocation leaks a literal `--` argument
    // to the script on pnpm (unlike npm), so the bare separator is banned in
    // scripts, workflows, and docs; spell `pnpm run <script> --flag`.
    () =>
      run('node', [
        '.vowen/scripts/check/pnpm-run-flags-have-no-bare-dash.mts',
      ]),
    // Prose in tracked markdown must reference a PR/issue as a clickable
    // `[#N](url)` link, not a bare `#N` — dead text in a rendered .md or a
    // terminal report. Complements the anti-backref rule (bare `#N` is correct
    // in a commit body, where it auto-links); reuses scan-comments' ref shapes.
    advisoryReleaseStep([
      '.vowen/scripts/check/pr-refs-in-docs-are-linked.mts',
    ]),
    // No commit message carries an AI-attribution trailer and no branch uses an
    // AI-agent tool prefix. Both are vowen commit-format policy, and both are
    // scored as automation signals by the public @unveil/identity engine.
    () =>
      run('node', ['.vowen/scripts/check/commits-have-no-ai-attribution.mts']),
    // Commit-time twin of markdown-filenames-are-canonical-at-edit: every tracked .md has a
    // canonical filename (lowercase-hyphens, or an allowlisted SCREAMING_CASE name
    // only at root/docs/.claude). Reuses the guard's classifyMarkdownPath predicate.
    advisoryStep([
      '.vowen/scripts/check/markdown-filenames-are-canonical-at-commit.mts',
    ]),
    // Commit-time twin of golden-fixtures-are-named-golden-at-edit: no tracked test fixture is
    // named `*.expected.json` (must be `*.golden.json`). Reuses the guard's
    // goldenTarget predicate.
    advisoryStep([
      '.vowen/scripts/check/golden-fixtures-are-named-golden-at-commit.mts',
    ]),
    // Commit-time twin of gitignore-is-single-file-at-edit: every ignore entry lives in
    // the single root .gitignore — no tracked nested per-dir .gitignore. Reuses
    // the guard's isNestedGitignore predicate.
    () =>
      run('node', [
        '.vowen/scripts/check/gitignore-is-single-file-at-commit.mts',
      ]),
    // A bare deny line under a deny-by-default root decides nothing. Report-only
    // until the 26 allow-by-default members carry the header (MODE in the check).
    () =>
      run('node', [
        '.vowen/scripts/check/gitignore-deny-lines-are-not-redundant.mts',
      ]),
    // Defence-in-depth under no-self-referential-symlink-guard: `node_modules/`
    // with a trailing slash matches a DIRECTORY, so a node_modules SYMLINK is
    // stageable and one shipped. Report-only until the six trailing-slash
    // members are fixed (MODE inside the check).
    () =>
      run('node', ['.vowen/scripts/check/node-modules-symlink-is-ignored.mts']),
    // The `safeDelete` a member RESOLVES is a published build, not vowen-lib's
    // source, and a `force !== false` spelling there disables the cwd-and-above
    // guard for every caller. Probes the installed copy by behavior. Report-only
    // until a corrected release is pinned (MODE inside the check).
    () =>
      run('node', ['.vowen/scripts/check/consumed-safe-delete-is-opt-in.mts']),
    // Every hook and lint rule ships its required files and a same-named test.
    // A hook missing package.json still dispatches, so nothing else goes red
    // while the lockfile carries no importer for it. Shrink-only burn-down, so
    // a NEW artifact is gated strictly.
    () =>
      run('node', ['.vowen/scripts/check/vowen-artifacts-are-complete.mts']),
    // A soak exclusion's SHAPE carries meaning: versionless is a standing
    // exemption, sound only for a vowen-published package; versioned admits
    // exactly one reviewed third-party release. A versionless third-party entry
    // is a permanent bypass for a publisher nobody vetted.
    () =>
      run('node', [
        '.vowen/scripts/check/soak-excludes-match-package-trust.mts',
      ]),
    // A `github-action` channel member ships the repo itself at a git tag —
    // the runner executes the committed dist/, not src/. Flags a repo whose
    // dist/ was last rebuilt before its src/ last changed, report-only until
    // the first github-action member onboards (ENFORCING inside the check).
    () => run('node', ['.vowen/scripts/check/committed-dist-is-current.mts']),
    // A floating alias tag (`v1`, `v1.3`) either tracks the newest release on
    // its line or does not exist. An alias left frozen after the workflow that
    // moved it is deleted silently pins every existing consumer to an old
    // release forever, report-only until the first github-action member
    // onboards (ENFORCING inside the check).
    () =>
      run('node', [
        '.vowen/scripts/check/github-action-aliases-are-not-frozen.mts',
      ]),
    // DRY bypass-phrase gate: a defineHook hook that references an `Allow <slug>
    // bypass` phrase must declare it as `bypass:` metadata (single source →
    // detector + footer), never hand-write it. Catches drift regressions.
    () => run('node', ['.vowen/scripts/check/bypass-phrases-are-metadata.mts']),
    // package.json's packageManager + engines.{pnpm,npm} are GENERATED from
    // external-tools.json, the single source; this gate fails on drift.
    () =>
      run('node', ['.vowen/scripts/check/package-manager-pins-are-synced.mts']),
    // A VOWEN tool belongs in .vowen/scripts/setup/external-tools.json beside
    // its installer; .config/repo/external-tools.json is for tools only this
    // repo needs. Two copies meant the pin depended on which file you opened.
    () =>
      run('node', [
        '.vowen/scripts/check/external-tools-are-declared-once.mts',
      ]),
    // Every package the member config declares dual-use carries the persistent
    // manifest class, a substantive DISCLOSURE, and ships it in the tarball —
    // and every manifest claiming dual-use is declared in the member config.
    () =>
      run('node', [
        '.vowen/scripts/check/dual-use-declarations-are-complete.mts',
      ]),
    // Every DISCLOSURE states only what its manifest can prove: all bin keys
    // named, the package name and repository URL present, Sentry-class
    // dependencies disclosed as telemetry, and both policy-mandated topics
    // covered. npm Trust & Safety reads the file — an inaccurate disclosure
    // is legal exposure. Prose quality lives in the writing-disclosures
    // skill; this is the mechanical floor. Strict.
    () =>
      run('node', [
        '.vowen/scripts/check/disclosure-content-is-grounded.mts',
        '--quiet',
      ]),
    // A lint config's `!` re-include must never re-expose vendored files to
    // lint/--fix, the acorn wasm-bindgen glue break. Fails when a vendored glob
    // is left before the last negation.
    () =>
      run('node', ['.vowen/scripts/check/lint-configs-protect-verbatim.mts']),
    // Directory ignores must cover explicit files as well as directory scans.
    () =>
      run('node', [
        '.vowen/scripts/check/directory-ignore-patterns-are-recursive.mts',
        '--quiet',
      ]),
    // No script decides whether a cross-tool alias mirror is current: it is
    // gitignored, every release rebuilds it, and the pack's downloader places
    // it. This step keeps it that way.
    () => run('node', ['.vowen/scripts/check/alias-mirrors-are-ungated.mts']),
    // Code is law for the onboarding skill's CI step: the ci:local script keeps
    // its canonical local-ci flag set, and the local-ci Dockerfile, when adopted
    // stays byte-identical to the template.
    () => run('node', ['.vowen/scripts/check/ci-local-is-canonical.mts']),
    // The scope-mode vowen scripts (test/lint/check) default to MODIFIED —
    // vacuous on a clean CI checkout. A bare `pnpm test` in the canonical CI
    // template once false-greened the whole vowen; workflow invocations must
    // name their scope (--all in CI) or pass explicit paths.
    () =>
      run('node', [
        '.vowen/scripts/check/workflow-scripts-are-explicit-scope.mts',
      ]),
    // Registration <-> file lock-step: a pathspec-scoped commit (sync,
    // --only) once landed a check registration without its check file,
    // breaking HEAD's check --all until a follow-up. Index-aware: run with
    // the split staged, it fails BEFORE the commit exists.
    releaseStep(['.vowen/scripts/check/check-registrations-resolve.mts']),
    // Local CI can't parse a gh-aw compiled .lock.yml (GitHub's
    // @actions/workflow-parser crashes on its agent-runtime jobs). The
    // ci/local/run.mts wrapper turns that cryptic crash into an
    // informative error/skip; this gate keeps the wrapper's guard surface intact.
    () =>
      run('node', ['.vowen/scripts/check/local-ci-skip-locks-is-guarded.mts']),
    // Cost routing twin: a programmatic AI spawn that pins a model must also pin
    // reasoning effort (CLAUDE.md token-spend). The lib makes effort optional —
    // this gate is the enforcement the optional field can't provide. Vocab per
    // backend: .claude/skills/vowen/shared/multi-agent-backends.md.
    () =>
      run('node', ['.vowen/scripts/check/ai-spawns-have-paired-effort.mts']),
    // Single-source AI spawn helpers: ban duplicate buildArgs/spawnAiAgent
    // forks that drift from .vowen/scripts/ai/spawn.mts.
    () =>
      run('node', ['.vowen/scripts/check/ai-spawn-helpers-are-canonical.mts']),
    // Fable-5 refusal fallback: every claude-fable-5 spawn must either route
    // through spawnTierWithFallback('fable',…) or read result.refused /
    // result.servedByFallback so a classifier refusal isn't silently swallowed.
    // Also blocks budget/thinking knobs on Fable (adaptive-only) and hand-rolled
    // --model <fable> argv that bypasses spawnAiAgent. See
    // docs/vowen/agents.md/fable-fallback.md.
    () =>
      run('node', ['.vowen/scripts/check/fable-spawns-have-opus-fallback.mts']),
    // Subagent return contract twin: the status union and the table in
    // agent-delegation.md must list the same four states, so an orchestrator
    // reading the doc routes on a contract the code honors, code is law.
    advisoryStep(['.vowen/scripts/check/subagent-status-doc-is-current.mts']),
    // Review-pipeline ordering is a contract: the reviewing-code skill's
    // spec-compliance pass must precede the quality passes (discovery /
    // remediation) in ALL_ROLES, so a quality review never runs on out-of-scope
    // code. Parses run.mts and fails if the order regressed, code is law.
    () => run('node', ['.vowen/scripts/check/review-stages-are-ordered.mts']),
    // Model-pricing data stays fresh: the cost-ladder figures in skill-model-
    // routing.md drive tier routing, and vendor prices move. Parses the doc's
    // MODEL-PRICING-SNAPSHOT date and REMINDS (non-fatal) when it's >35 days old,
    // pointing the fix at the researching-recency skill. Turns the prose
    // "re-verify if stale" note into an enforced surface, code is law.
    () => run('node', ['.vowen/scripts/check/pricing-data-is-current.mts']),
    // The other half of pricing freshness: a snapshot can be one day old and
    // still carry NO entry for the model doing most of the work, because a
    // refresh only re-prices ids already in the file. This gate reads what the
    // machine actually billed out of the local transcripts and fails when one of
    // those models resolves to no usable price - the case where every cost
    // figure over that traffic reads as zero and nothing goes red. Default tier
    // rather than release: an unpriced default model silently zeroes the budget
    // it is supposed to enforce, so it has to fail where people actually run.
    // The scan is bounded to a short lookback, and a machine with no transcripts
    // (CI, a fresh checkout) skips loudly rather than passing vacuously.
    () =>
      run('node', [
        '.vowen/scripts/check/priced-models-cover-observed-usage.mts',
      ]),
    // The assumption UNDER every spend figure: that message.id + requestId names
    // one billed request. Measured, 53.7% of transcript records are copies, so
    // counting raw records nearly doubles the bill. It can break two ways and
    // both are silent - a record with neither id over-states, and one message id
    // under two request ids means retries bill separately so merging them
    // under-states. A transcript format change ships with a client release, not
    // with a commit here, so nothing else would notice.
    () => run('node', ['.vowen/scripts/check/usage-dedup-key-is-sound.mts']),
    // Multi-agent routing is legal: every skill's per-role `preferenceOrder`
    // names a known backend and never lists a hybrid one (opencode), which the
    // resolver never auto-picks. Catches a dead/no-op entry at commit time that
    // the runtime would silently skip. Mirrors the local AI backend registry;
    // see _shared/multi-agent-backends.md.
    () => run('node', ['.vowen/scripts/check/backend-routing-is-legal.mts']),
    // Every vowen subagent is either routed to an offload backend or records why
    // it stays on the metered Claude seat. Catches the two silent halves: a
    // table entry the agent file knows nothing about (offloaded on paper only),
    // and a new agent nobody decided where to run (defaults to the expensive
    // one). Table: _shared/agent-offload.mts.
    () =>
      run('node', [
        '.vowen/scripts/check/agent-offload-routes-are-declared.mts',
      ]),
    // The OS keychain is read only through the helper that short-circuits
    // under a test runner. A prompt blocks a suite until it times out, then
    // fails on a correctly configured machine; on a statusline it asks for a
    // password every render.
    () =>
      run('node', ['.vowen/scripts/check/keychain-reads-are-test-safe.mts']),
    // No GitHub credential sits in plaintext at rest. gh-token-hygiene governs
    // where the token lives; this governs who can ask for it, which is the
    // question an agent session makes urgent - every command runs as the same
    // OS user, so anything git hands out without a prompt is already in reach.
    () =>
      run('node', ['.vowen/scripts/check/git-credentials-are-not-ambient.mts']),
    // Every credential helper still names a program that exists. A helper
    // pinning an absolute path rots when a package manager moves the binary,
    // and git reports the result as "could not read Username", which reads as
    // an auth failure and sends the operator to re-authenticate instead of to
    // the path.
    () => run('node', ['.vowen/scripts/check/credential-helpers-resolve.mts']),
    // No committed surface points at a first-party Chinese AI endpoint. Bans
    // HOSTS rather than vendors: what matters is where inference RUNS, not
    // where a model's weights came from, so Kimi and DeepSeek served by
    // Fireworks or Synthetic are US-hosted and never flagged.
    () =>
      run('node', [
        '.vowen/scripts/check/endpoints-are-outside-china-jurisdiction.mts',
      ]),
    // Code is law: every hook + vowen/* rule ships thorough tests (both arms,
    // every branch). A token or absent test fails the gate.
    () => run('node', ['.vowen/scripts/check/hooks-have-unit-tests.mts']),
    () => run('node', ['.vowen/scripts/check/lint-rules-have-unit-tests.mts']),
    // A test targeting a synced dir-mirror source must import the CANONICAL
    // copy under template/base/universal/**, not the live mirror — a mirror import reads
    // the previous revision and deadlocks the commit that changes the source.
    // No-ops cleanly in member repos without a template/ tree.
    () =>
      run('node', ['.vowen/scripts/check/tests-read-canonical-sources.mts']),
    // No husk hook dirs: a hook directory holding only node_modules/ (no
    // index.mts / install.mts / README.md) is a rename leftover — git moved the
    // tracked files, the untracked node_modules stayed behind under the old name.
    // 10 such husks accumulated before this gate (2026-06-06). Fails check --all
    // so the next rename sweeps its own leftover.
    () => run('node', ['.vowen/scripts/check/hook-dirs-are-not-husks.mts']),
    // Every exporting hook's main() must run only behind the entrypoint guard
    // (`if (process.argv[1] && import.meta.url === ...)`). A bare top-level
    // `main()` / `await withEditGuard(...)` hangs the hook's test on import —
    // this exact hang hit 15 hooks before the gate. Fails check --all so the
    // next hook that forgets the guard is caught, not silently hung.
    () =>
      run('node', ['.vowen/scripts/check/hook-main-is-entrypoint-guarded.mts']),
    // The git pre-commit hook itself must stay bounded: every heavy optional
    // step (`pnpm lint`, `pnpm test`) has to run through the bounded runner
    // kills the process group on timeout, fails open, and the declared
    // budget must stay at or under the cap — the same "never hang" invariant
    // hook-main-is-entrypoint-guarded enforces for hooks, applied to the
    // commit path itself. No-ops where the repo carries no
    // .git-hooks/vowen/pre-commit.
    () => run('node', ['.vowen/scripts/check/precommit-steps-are-bounded.mts']),
    // A shell hook that runs a fallible command and drops its non-zero status
    // is a gate that only PRINTS. The vowen pre-commit ran the Vowen security
    // step as a bare `node …/pre-commit.mts`, so every refusal that file owns
    // (secrets, .DS_Store, private paths, catastrophic mass deletion) printed
    // and was ignored in every synced repo. Reviewing the logic never finds
    // this class — only checking the boundary between the logic and its
    // consequence does. Covers the whole .git-hooks/ corpus (dispatchers,
    // vowen/, repo/, _shared/*.sh); accepts `set -e`, `|| exit $?`, an
    // if-condition, `exec`, and a documented `|| true`.
    () =>
      run('node', [
        '.vowen/scripts/check/git-hooks-have-exit-status-propagation.mts',
      ]),
    // Every hook dir must be WIRED — gen/hook-dispatch discovers + wires each by
    // its defineHook `hook` export (dispatched) or a SIDE_EFFECT entry (spawned).
    // ADVISORY, never fails: surface `_shared/` hook-helper exports with no
    // in-repo consumer — dead weight in the synced layer / a DRY signal. Can't
    // hard-gate: some are consumed out-of-repo, user-global dispatch, and removal
    // is a judgment call. The vowen DRY sweep is plan-only.
    () =>
      run('node', ['.vowen/scripts/check/shared-hook-helpers-are-used.mts']),
    // A security primitive with no callers is not a control. An export whose
    // doc names the threat it refuses (an SSRF gate, a shadow-bin walker, a
    // PATH de-poisoning resolver) must have a non-test caller in this repo —
    // tests prove it works, never that it is wired, and a dormant one reads as
    // coverage to the next person who greps for it. A primitive legitimately
    // awaiting a caller records that in its own doc (`@unused <reason>` /
    // `@security-disposition <reason>`); silence fails. Zero candidates warns
    // loudly rather than false-greening.
    () =>
      run('node', [
        '.vowen/scripts/check/security-primitives-have-consumers.mts',
      ]),
    // Error messages are UI (CLAUDE.md "Error messages"): no bare vague-only
    // `throw new Error("invalid")` across the source tree. Commit-time twin of the
    // error-messages-are-thorough-at-edit Stop hook — shares the classifier so the two
    // can't drift. Reporting candidates the human rewrites; never auto-fixed.
    advisoryStep([
      '.vowen/scripts/check/error-messages-are-thorough-at-commit.mts',
    ]),
    // Rule citations are generic (CLAUDE.md "Compound lessons into rules"): a
    // `**Why:**`/incident line in vowen rule prose (CLAUDE.md, docs/vowen/agents.md/
    // vowen, SKILL.md, hook READMEs) must be a timeless example, not a dated log
    // — no ISO dates, version deltas, percentages, or commit SHAs (they age into
    // a changelog + leak detail in a vowen-duplicated file). Commit-time twin of
    // the rule-citations-are-generic-at-edit hook; shares the matcher so the two can't drift.
    advisoryStep([
      '.vowen/scripts/check/rule-citations-are-generic-at-commit.mts',
    ]),
    // Naming consistency: every check basename reads as an ASSERTION (states the
    // invariant it guarantees — paths-are-canonical, lock-step-refs-resolve), so
    // the check/ dir reads as a spec. A bare-topic name, paths, provenance, fails.
    advisoryStep(['.vowen/scripts/check/check-names.mts']),
    // A recorded vowen rename is FINISHED, not half-done. When a file carries a
    // `renamed-from: <old>` marker, the prior name must be fully gone — absent as
    // a live file (script / hook dir / lint rule) AND unreferenced across the
    // vowen surfaces. Catches the incoherent old-and-new-coexist state a rename
    // leaves when it lands across some files but not all (the structural twin of
    // the plan-review-nudge "settle the shape before the sync" nudge).
    advisoryStep(['.vowen/scripts/check/name-rename-is-complete.mts']),
  ]
}
