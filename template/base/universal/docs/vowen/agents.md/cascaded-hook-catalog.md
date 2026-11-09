# Cascaded keel hook + shared-module catalog

Reference catalog for the keel hooks, `_shared` helpers, oxlint rules, and
reminder family that cascade byte-identical to every keel repo via the
directory entries in `scripts/repo/commit-cascade/manifest/identical-files.mts`
(`.claude/hooks/vowen`, `.config/vowen/oxlint-plugin/vowen`, `scripts/vowen`, …). These
are NOT per-array-element annotations: each item below ships via its parent
directory mirror, not its own `IDENTICAL_FILES` entry. This catalog lives here
(not inline) so the manifest stays under the file-size cap; edit it when adding
or changing a cascaded hook/rule.

## Hook config + `_shared` helpers

- **Claude Code hook config** - wires every keel hook into its lifecycle event.
  NOT byte-copied (settings.json is handled by `scripts/repo/commit-cascade/checks/settings-merge.mts` as a
  partial-canonical file): the keel portion comes from the template's
  settings.json, but each keel repo can additionally wire `hooks/repo/<name>/`
  entries via the per-hook `hook.json` declaration. The fixer merges template +
  repo declarations so cascades don't clobber local hook wiring. See
  `cascade-preserve-repo-hook-wiring.md`.

<details>
<summary><b>The hooks/_shared helper modules</b>: keel-repos, shell-command, transcript, peer-paths, payload, hook-env, token-patterns, keel-root, stop-nudge, and the acorn-wasm ast bundle</summary>

- **`hooks/_shared`** - helpers consumed by multiple Bash-tool hooks:
  - `keel-repos.mts` - single source of keel membership (the broad
    pushable/importable set, wider than the cascade roster). Shared by
    cross-repo-guard + no-non-keel-push-guard so the two can't drift on which
    repos count as "ours". Exports `KEEL_REPO_NAMES` + `isKeelRepo()` +
    `slugFromRemoteUrl()`.
  - `shell-command.mts` - AST-ish shell parser (wraps shell-quote) shared by the
    structure-sensitive Bash guards. Replaces regex command detection so
    `$var`/eval/`$(…)` indirection is seen, not evaded. shell-quote is a
    keel-wide catalog devDep (resolves from root node_modules, the ancestor
    every hook +_shared walks up to).
  - `transcript.mts` - centralizes `readStdin()` + the JSONL user-turn parser (3
    shape variants) used by every hook that needs the `Allow <X> bypass` phrase
    scan. Before extraction the parser was copy-pasted across no-revert-guard /
    no-keel-fork-guard / excuse-detector.
  - `scripts/vowen/worktree/ownership.mts` - worktree admission based on the
    creator's harness/session identity and the resolved default branch.
  - `payload.mts` - canonical types for the PreToolUse JSON payload (`tool_name`,
    `tool_input`). Provides `ToolCallPayload`, `ToolInput`, and `readCommand` /
    `readFilePath` / `readWriteContent` narrowing helpers. Replaces 7 hand-rolled
    `tool_input` type variants that lived in individual hooks.
  - `hook-env.mts` - `isHookDisabled(slug)` + `hookLog(slug, ...lines)`.
    Standardizes the `KEEL_<SLUG>_DISABLED` env-var convention plus the
    prefixed-stderr writer hooks have been duplicating by hand.
  - `token-patterns.mts` - canonical catalog of secret-bearing env-var key names.
    Shared by token-guard (Bash) and no-token-in-dotenv-guard (Edit|Write); both
    scan for the same vendor / generic shapes. Categorized by vendor (Keel, LLM
    providers, GitHub, Linear, Notion, AWS, Stripe, etc.) so consumers can opt
    out per category; `ALL_TOKEN_KEY_PATTERNS` is the default union.
  - `keel-root.mts` - walks up from cwd to find the keel source
    checkout. Used by the user-global keel-dispatch hook so keel-only
    hooks (new-hook-claude-md-guard, drift-check-nudge) can fire from any
    keel-repo session. Must cascade since the dispatcher imports it via the
    resolved keel path.
  - `stop-nudge.mts` - shared scaffold for the Stop-hook reminder family.
    Provides a `runStopReminder(config)` that handles stdin parse, code-fence
    stripping, pattern sweep, and stderr emit. Must cascade alongside the
    reminder hooks or imports fail at hook startup.
  - `_shared/ast/` - shared acorn-wasm parser for hooks that need structural
    JS/TS parsing (error-messages-are-thorough-at-edit relies on `findThrowNew`). The
    `.wasm` blob + bindgen + sync wrapper must cascade as a unit.

</details>

## Reminder family (Stop hooks)

Stop hooks that emit informational stderr (never block) when the most-recent
assistant turn matches a pattern. All share `.claude/hooks/vowen/_shared/stop-nudge.mts`. Listed
in `.claude/settings.json` under the Stop block; missing any breaks every Stop
hook in the repo. Members include comment-tone, perfectionist,
squash-history-nudge,
stale-process-sweeper, sweep-ds-store, auth-rotation-nudge, excuse-detector,
dont-blame-user-nudge (BLOCKING), no-orphaned-staging, dirty-worktree-stop,
dont-stop-mid-queue-nudge, drift-check-nudge, plan-review-nudge,
commit-pr-nudge, pointer-comment-nudge, path-regex-normalize-nudge,
prefer-rebase-over-revert-nudge, public-surface-nudge,
enterprise-push-property-nudge.

## Guards + blockers

The bulk of the catalog is PreToolUse(Edit|Write|Bash) blockers and the few
PostToolUse rewriters. Each names its event, what it blocks, and its bypass
phrase (where one exists):

<details>
<summary><b>Guard roster</b>: each blocker's lifecycle event, what it refuses, and its bypass phrase where one exists</summary>

- **parallel-agent-edit-guard** - PreToolUse admission for edits and shell
  commands: topic worktrees require the creator's session identity; same-session
  sibling-repository access emits a notice; peer and unowned worktrees remain
  blocked. The default branch is a shared landing destination.
- **token-guard** - refuses Bash that leaks secrets to stdout (env dumps,
  unredacted `.env` reads, curl with Authorization to raw stdout, literal
  token-shape in command).
- **trust-downgrade-guard** - PreToolUse(Bash + Edit|Write) for any action that
  weakens a supply-chain trust gate (trustPolicy override, minimumReleaseAge=0,
  `--dangerously-*`, dropping blockExoticSubdeps). Bypass: `Allow trust-downgrade bypass`.
- **path-guard** - refuses `.mts`/`.cts` edits that construct a multi-stage build
  path inline or traverse into a sibling package's build output. Pairs with
  `scripts/vowen/check/paths-are-canonical.mts`.
- **paths-mts-inherit-guard** - PreToolUse(Edit|Write) for sub-package
  `scripts/vowen/paths.mts` whose content doesn't `export *` from the nearest
  ancestor. Repo-root exempt. Bypass: `Allow paths-mts-inherit bypass`.
- **plan-location-guard** - PreToolUse(Edit|Write|MultiEdit) for plan-shaped `.md`
  writes to tracked locations; plans belong at `<repo-root>/.claude/plans/`.
  Bypass: `Allow plan-location bypass`.
- **pull-request-target-guard** - PreToolUse(Edit|Write) for workflow YAML
  combining `pull_request_target` + fork-HEAD checkout + execute-fork-code.
  Bypass: `Allow pr-target-execution bypass`.
- **readme-keel-shape-guard** - PreToolUse(Edit|Write|MultiEdit) for root
  README.md violating the canonical skeleton. Bypass: `Allow readme-keel-shape bypass`.
- **workflow-sha-pins-are-stamped-at-edit** - PreToolUse(Edit|Write) for `uses: <action>@<sha>`
  lines lacking the `# <tag-or-branch> (YYYY-MM-DD)` staleness comment.
- **check-new-deps** - PreToolUse(Edit|Write) refusing new dependency additions
  without a Keel score check.
- **cross-repo-guard** - PreToolUse(Edit|Write) refusing path references to another
  keel repo (`../<keel-repo>/…` or `…/projects/<keel-repo>/…`); import via
  a Vowen-local helper when the required operation is implemented locally.
- **gitmodules-comment-guard** - PreToolUse(Edit|Write) reminder ensuring each
  `[submodule]` has a `# name-version` annotation.
- **lock-step-ref-nudge** - PreToolUse(Edit|Write) breadcrumb for malformed
  `Lock-step` comment shapes + stale opted-in references. Spec:
  `docs/vowen/agents.md/parser-comments.md` §5–6.
- **logger-guard** - PreToolUse(Edit|Write) refusing direct stream writes
  (`process.std{err,out}.write`, `console.*`) in source; suggests `getDefaultLogger()`.
- **no-revert-guard** - PreToolUse(Bash) refusing destructive git
  (checkout/clean/reset/restore/rm/stash) + hook bypasses (--no-verify,
  HUSKY=0, a redirected core.hooksPath, --no-gpg-sign) unless the canonical
  `Allow <X> bypass` phrase is in a recent user turn. `git revert` is NOT
  covered: it appends an inverse commit and loses no work, so the keel
  handles it with `prefer-rebase-over-revert-nudge` instead.
- **no-force-push-guard** - PreToolUse(Bash) refusing a `git push` carrying
  any force flag (--force, -f, --force-with-lease, --force-if-includes)
  unless `Allow force-push bypass` (or a legacy alias) is in a recent user
  turn; teaches the keel default `--force-with-lease=<branch>:<expected-sha>`.
- **no-ext-issue-ref-guard** - PreToolUse(Bash) refusing commit / `gh` message
  bodies that reference a non-example-org `<owner>/<repo>#<num>` (stops upstream spam).
- **no-non-keel-push-guard** - PreToolUse(Bash) allowing one-commit PR branch
  pushes to their own origin and gating other non-keel pushes.
- **no-experimental-strip-types-guard** - PreToolUse(Bash) refusing
  `--experimental-strip-types` (stable since Node 22.6, default-on in 24+).
- **prefer-rebase-over-revert-nudge** - PreToolUse(Bash) reminder nudging toward
  `git reset --soft` / `git rebase -i` when `git revert` targets an unpushed commit.
- **no-meta-comments-guard** - PreToolUse(Edit|Write) refusing task/plan/removed-code
  comments (`// Plan:`, `// As requested`, `// removed X`).
- **no-disable-lint-rule-guard** - PreToolUse(Edit|Write) refusing `"rule": "off"`/`"warn"`.
  Bypass: `Allow disable-lint-rule bypass`.
- **no-file-scope-oxlint-disable-guard** - PreToolUse(Edit|Write) refusing
  file-scope `oxlint-disable`; forces per-call-site `oxlint-disable-next-line <rule> -- <reason>`.
- **no-underscore-ident-guard** - PreToolUse(Edit|Write) refusing new
  underscore-prefixed identifiers.
- **no-orphaned-staging** - Stop reminder listing staged-uncommitted paths.
- **overeager-staging-guard** - PreToolUse(Bash) refusing `git add` far from a
  commit step. Every repo MUST ship the dir (settings.json `Bash` matcher load contract).
- **private-name-nudge** - PreToolUse(Bash) refusing literal personal identifiers
  (pattern-based at write time; deliberately no canonical name list, since a
  denylist would itself leak the names).
- **new-hook-claude-md-guard** - PreToolUse(Edit|Write) refusing a new
  `.claude/hooks/<name>/index.mts` unless CLAUDE.md cites `(enforced by …)`.
- **no-blind-keychain-read-guard** - PreToolUse(Bash) refusing direct keychain
  READ calls (`security find-generic-password`, `secret-tool lookup`, …). Bypass:
  `Allow blind-keychain-read bypass`.
- **no-empty-commit-guard** - PreToolUse(Bash) refusing `--allow-empty` /
  `--keep-redundant-commits`. Bypass: `Allow empty-commit bypass`.
- **no-token-in-dotenv-guard** - PreToolUse(Edit|Write) refusing a real API token
  in `.env`/`.envrc`. Bypass: `Allow dotenv-token bypass`. Uses
  `.claude/hooks/vowen/_shared/token-patterns.mts`.
- **setup-security-tools** - Stop health-check for broken SFW shims + edition
  mismatches; reports, never auto-installs. Platform-aware token/shim repair
  (macOS Keychain / Linux secret-tool / Windows CredentialManager).
- **setup-firewall / setup-claude-scanners / setup-basics-tools**: three scoped
  install entrypoints importing from the umbrella's
  `.claude/hooks/vowen/setup-security-tools/lib/installers.mts`.
- **claude-md-section-size-guard** - PreToolUse(Edit|Write) capping per-`###`-section
  body length in the keel block (default 8 body lines; override
  `CLAUDE_MD_KEEL_SECTION_MAX_LINES`).
- **claude-md-size-guard** - PreToolUse(Edit|Write) refusing keel-block edits over 40KB.
- **commit-author-guard** - PreToolUse(Bash) refusing commits whose author email
  drifts from the canonical GitHub identity. Bypass: `Allow commit-author bypass`.
- **commit-message-format-guard** - PreToolUse(Bash) enforcing Conventional Commits
  and banning AI attribution. Bypass: `Allow commit-format bypass` / `Allow ai-attribution bypass`.
- **default-branch-guard** - PreToolUse(Bash) refusing hard-coded `main`/`master` in
  scripting contexts. Bypass: `Allow default-branch bypass`.
- **version-bump-order-guard** - PreToolUse(Bash) keeps package.json and
  CHANGELOG.md in one bump commit and requires version tags to point to it.
  Read-only tag queries and quality checks pass through.
- **markdown-filenames-are-canonical-at-edit** - PreToolUse(Edit|Write) refusing non-canonical markdown
  filenames (SCREAMING_CASE allowlist at root/docs/.claude only).
- **no-keel-fork-guard** - PreToolUse(Edit|Write|MultiEdit) refusing edits to
  keel-canonical paths in downstream repos. Bypass: `Allow keel-fork bypass`.
- **release-workflow-guard** - PreToolUse(Bash) refusing `gh workflow run/dispatch`
  against publish/release workflows unless dry-run-verified.
- **scan-label-in-commit-guard** - PreToolUse(Bash) refusing commit bodies with
  scan-report labels (B1/M9/H3/L4). Bypass: `Allow scan-label-in-commit bypass`.

</details>

## CLAUDE.md offshoot references

Long-form expansions of the keel-canonical CLAUDE.md rules live under
`docs/vowen/agents.md/`, which cascades via the `docs/vowen/agents.md` directory
entry (per-file entries redundant, since the rm-and-copy dir mirror covers them).
`no-local-fork.md` is among them (linked by both no-keel-fork-guard
and the CLAUDE.md keel block). The old `keel/` tier under `docs/agents.md/` is
retired (tombstoned in `REMOVED_FILES`); downstream repos may add their own
`docs/<repo>/agents.md/` subdirectory for repo-specific docs.
