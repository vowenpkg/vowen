# Push policy

## Protected release branches

Declare release branches in `.config/repo/vowen.json` under `github.protectedBranches`, for example `"protectedBranches": ["v1.x"]`. Vowen audits each exact branch and manages a separate repository ruleset for it. The ruleset requires one approval, dismisses that approval when new commits arrive, blocks deletion and force-push, and has no bypass actors. The default branch keeps its existing review policy. The Vowen check can create or converge only its own named ruleset with `--fix`; it does not modify organization or enterprise rulesets.

## The rule

Include focused regression tests when implementing fixes. Run them as required background follow-ups without a separate permission prompt.
Record the candidate SHA before delivery. Preserve the follow-up when a push succeeds, fails, or has an uncertain outcome.
Keep landing, push confirmation, and release preparation in the foreground. Report tests and CI as pending until their exact revision has verification evidence.
Required merge checks and artifact integrity checks still apply before their respective writes.
The shared push queue and exact-CI verifier own this obligation; a confirmed push does not clear it.

For routine delivery, use an ordinary `git push`; the repository's current GitHub settings decide whether it is allowed. `pnpm run github:admin:push` is a separate opt-in path for approved temporary settings changes, not a general push helper. After a normal push is rejected, use it only with the explicit custom-property exemption approval described below.

For a verified admin squash merge, run `pnpm run github:admin:merge --pr <number> --expected-source <sha>`. It requires an open, non-draft PR to the actual origin push destination's default branch, a GitHub-verified head signature, current passing PR checks, and successful exact-head CI. It re-reads the head and base immediately before the merge and verifies the merge receipt. Post-merge CI is checked against the squash commit SHA.

An instruction to push does not authorize changing custom properties. Attempt delivery with existing protections. On rejection, show the exact blocker and any proposed temporary property changes. Require the operator to type `Allow custom-property exemption bypass` before enabling an exception. Pass that phrase in `VOWEN_CUSTOM_PROPERTY_EXEMPTION_APPROVAL` for the approved invocation only; never persist it in configuration. An active audit ruleset alone does not justify an exemption. Restore and verify every approved temporary change after delivery. Recovery of an earlier approved change must still restore its saved values.

Admin push and merge use the same local repository lock and SQLite recovery row. Push preparation reuses the live inherited ruleset listing to select temporary property changes. Normal and force-with-lease pushes skip exemptions for absent or inactive enterprise rulesets. Incomplete listings block delivery. The permanent `doesnt-touch-customers` classification exempts customer review, not the independent Actions audit. Without live ruleset evidence, recovery and merge retain conservative exemption handling. Commands save original values before writing, read back applied values, and restore saved values after the attempt. An audit exception already set to `true` remains `true`. Permanent customer classification stays unchanged. A confirmed squash SHA is saved before post-merge CI follow-up. Failed restoration or follow-up persistence keeps recovery state. Unknown receipts are never retried automatically. GitHub compare-then-patch is not atomic, and the local lock does not serialize other machines or manual changes.

Verify the authenticated account's admin permission on the actual origin push destination. Unknown permission, a different push destination, and an ambiguous refspec do not qualify. This permission applies to a single non-force default-branch push. Commit hooks and force-push authorization retain their own rules.

The command verifies live admin permission and the required ruleset before changing repository properties. It restores changed properties after delivery. Resolve any reported failure before another push.

### Protection restoration is part of delivery

After every admin push or merge, verify and report whether all temporary
repository protections and properties were restored. Include the restoration
result with the confirmed remote SHA; a successful ref update alone does not
complete the security follow-up. If restoration fails or its state is unknown,
prioritize recovery before another protected write or routine follow-up, and
report the unresolved state clearly. Keep the command's recovery record intact
until the saved settings are restored and verified.

## Required CI verification pass

After an admin push, run `pnpm run ci:gates --remote`. Use `--branch=<branch>` for another pushed branch. The command checks CI for the exact pushed commit. Repair local failures with `pnpm run fix`, then commit, push, and check the new revision.

Landing is an event-driven hook chain. `auto-land-on-edit` and `auto-land-on-stop` call `.vowen/scripts/land.mts` to create signed local commits. `auto-push-on-stop` detects admin permission and runs `github:admin:push` with the captured source SHA. A confirmed receipt must match the SHA and branch and confirm restored protections. The hook records a pending CI verification task in runtime state. Subsequent Stop events keep that task active until the exact pushed revision passes verification. The `pushing` skill uses the same policy for manual pushes.

Permission routing uses the authenticated account and exact origin push destination as cache keys. Vowen Lib memoization and the state database retain successful probes for five minutes. Account or destination changes require another permission probe. Failed probes grant no permission and remain uncached. Each admin transaction verifies live permissions before changing repository properties.

For pushes outside the verified admin path, run the full pre-push gate before pushing. The CI verification requirement applies after every push.

Lint, formatting, and coverage are advisory quality reports. The quality
workflow runs these reports on their scheduled cadences and on demand.
These reports are not required merge or release gates. Type, tests, security,
build, provenance, release-integrity, and repository-protection checks remain
required where they apply.

A reminder fires when `gh pr create` is invoked without an explicit user directive ("PR this", "open a PR"). Enforced by `.claude/hooks/vowen/pr-vs-push-default-nudge/`.

### Quality workflow scope

The quality workflow checks the full tree from a clean checkout. Its schedules
and manual scopes separate lint, coverage, and optional health reports. Run it
on demand with `workflow_dispatch`. Its result is advisory. The
type gate remains whole-project because a type error can affect files outside
the changed range.

## Repo modes (tier)

The roster assigns each repo a push/land mode via `_shared/repo-mode.mts` (membership x tier):

- A roster tier describes the repository. It does not establish the authenticated account's admin permission.
- Verified admins use the default-branch push policy above. Other operators retain the protected-branch permission checks.
- Force pushes through ordinary push commands retain the strict `Allow force <branch> bypass` requirement. The phrase authorizes the exact branch only, and the command must still use a pinned `--force-with-lease`. Verified admins can use the explicit lease-pinned mode described below.

The `tier` field lives on each `vowen-repos.json` entry and describes that repository's push and land mode. A `defineHook` `mode` spec field stands vowen-governance hooks down in a non-vowen repo. The structural `scope: 'convention'` field stays the style gate, so a foreign repo with `.config/` gets conventions, not governance.

## Enterprise-ruleset escape hatch

Some example-org repos sit under an enterprise-level ruleset (Vowen enterprise → ruleset attached to `refs/heads/main`) that rejects direct pushes with:

```text
remote: - Required workflow '<name>' is not satisfied
remote: - Changes must be made through a pull request.
```

These rules apply above repository admin permission. Admin delivery uses the repository custom-property exceptions configured by the parent ruleset.

Admin push and merge apply both supported exceptions within the target repository and restore the prior values after the attempt.

### How it works

**Rule 1 - "Changes must be made through a pull request".** Two repo custom properties gate the sync's review-skip path:

- `doesnt-touch-customers`: permanent. Set it to `true` only when repository code never touches customer data and customers never interact with the repository.
- `temporarily-doesnt-touch-customers`: short-lived. The admin push command enables it only for a verified public-repository push. Its baseline is `false` for public repos and `true` for private and internal repos.

When either is set to the literal string `"true"`, the sync's `canSkipReviewGate()` check (in `scripts/repo/_shared/repo-properties.mts`) allows direct push for routine sync work. Anything else (`"false"`, `"Choose the value"` placeholder, missing entirely, API failure) falls back to "open a PR".

**Required workflow exception.** Admin delivery temporarily sets `disable-github-actions-security` to `true` before the write when the current value is `false`. The command verifies the change and restores the prior value afterward. A pre-existing `true` remains unchanged. The command does not scan Actions files, query secrets, or retry a rejected operation. Other GitHub requirements still apply.

The strict `=== "true"` match for `doesnt-touch-customers` is deliberate. A misconfigured token, transient API blip, or unset placeholder defaults to the safer "open a PR" path rather than silently pushing to main.

The `enterprise-push-nudge` hook surfaces the temporary review property after a PR-rule rejection. Workflow-only rejections receive no property bypass suggestion.

### Explicit admin settings-exemption push

Use `pnpm run github:admin:push` only when a normal push is blocked by repository settings and the operator explicitly authorizes a temporary exemption. It checks admin permission, the push destination, the live ruleset, and the captured remote SHA before changing properties. `--expected-source <sha>` pins `HEAD`; `--force-with-lease <remote-sha>` is only for a separately authorized history rewrite. It verifies signatures for newly reachable commits and the source tip. Tag pushes are unsupported.

For a public repo whose permanent `doesnt-touch-customers` property is `false`, the command temporarily sets `temporarily-doesnt-touch-customers` to `true`. Private repos keep that temporary property at their configured `true` baseline. The command saves changed values in the Vowen state database, restores them after the push, and reads the values back. A local lock prevents overlapping commands on the same user account. It does not coordinate separate hosts or manual property edits.

If restoration fails, the command keeps a recovery record and blocks the next admin push until it restores the saved values. If the remote ref matches neither the saved source SHA nor the saved prior SHA, the command keeps the delivery record and blocks another push. Resolve the remote state before retrying.

### Why not just `gh pr merge --admin`?

Admin-merge is a valid alternative but creates a transient PR + branch that needs cleanup. The property-flip path is cleaner for sync work where the intent is "this is routine maintenance, no review-gate value would be added."

For one-off pushes where review-gating IS the right answer, use the PR + admin-merge flow per the cross-repo handoff convention.

## Reading the hook's reminder

When the `enterprise-push-nudge` hook fires after a PR-rule rejection, it surfaces:

- The exact error pattern from the push output
- The temporary review property and its required literal value (`"true"`, not `true`, not `True`)
- A link to this doc and to the repo's properties page
- The current state of each surfaced property (queried via `gh api repos/<owner>/<repo>/properties/values`)

The hook is informational only. It does not modify the property or retry the push. The operator decides whether the bypass is appropriate for the current change set.
