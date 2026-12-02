# GITHUB_TOKEN cannot trigger other workflows

GitHub Actions suppresses every event created with the default `GITHUB_TOKEN` - pushes, `pull_request` open/close/reopen, issue events, tag creation. The only events that still fire are `workflow_dispatch` and `repository_shared`. This is a hardcoded platform behavior that prevents a workflow from recursively triggering itself.

**Why this matters:** an automated PR opened by a job using `GITHUB_TOKEN` (e.g. a `generate.yml` or `cron-weekly-update.yml` flow) leaves required CI and enterprise-audit checks stuck at "Waiting for workflow to run" - the `pull_request` event that would start them never fires.

## What does NOT work

- Opening a PR with `GITHUB_TOKEN` and expecting CI to start.
- The `gh pr close` + `gh pr reopen` "kick it" workaround - the API call still acts as `GITHUB_TOKEN`, so reopen fires no event either.
- Pushing a branch with `GITHUB_TOKEN` and expecting a `push`-triggered workflow.

**Why:** an automated-PR job opening its PR with `GITHUB_TOKEN` leaves required checks never starting; the close/reopen "kick it" workaround fires no event either, since the reopen still acts as `GITHUB_TOKEN`.

## What works

- A **PAT** or **GitHub App token** (not `GITHUB_TOKEN`) on the step that opens the PR / pushes - events it creates fire normally.
- `workflow_dispatch` / `repository_shared` from the same job - these are the two events `GITHUB_TOKEN` is allowed to raise, so a dispatch-driven downstream workflow is the supported chaining mechanism.

When designing a workflow that must trigger another workflow, reach for a dispatch event or a non-default token from the start; don't ship a `GITHUB_TOKEN` push/PR and discover the silence later.

## Developer maintenance and bot permissions

- Run settings sweeps locally with the developer's signed-in `gh` account. Verify the account and repository permissions before requesting settings.
- Apply this rule to every maintenance operation that needs permissions beyond the existing PR and Release App roles.
- Never add bot permissions, mint broader App tokens, or pass developer credentials into a hosted workflow to perform privileged maintenance.
- The Release token can write Contents. The PR token can write Contents, Issues, and Pull requests. Token actions accept no permission overrides.
- Keep approved job-token permissions separate from App permissions. Sweep jobs can use Actions write; package builds can use Packages write and OIDC.
- A developer can dispatch the remote `sweep-jobs.yml` workflow through `gh`. Settings sweeps execute on the developer's machine.
- In a member checkout, select its registered origin. Vowen-wide settings selection belongs in vowen.
- Print one identity line: `Executing sweep as <user> using <role> permissions.` Keep successful checks and permission skips silent.
- Skip settings that the account cannot read or change. Report checked, skipped, and unknown results through `--json`; skipped checks are not verified checks.
- Preserve real failures. Transport errors, rate limits, and server errors must fail the command instead of becoming permission skips.
- Run changes only through an explicit apply option. Audit access does not authorize changes.

`.vowen/scripts/check/app-tokens-are-scoped.mts` enforces the App token limits. Shared local account checks live in `.vowen/scripts/checks/local-settings.mts`.
The check runner excludes local settings checks from CI. Direct settings entry points also reject CI and App accounts.

## Future read-only audit App

No audit App is required for the current workflow. A future proposal must keep its key and grants separate from publishing and pull requests.

Limit that App to selected repositories and these repository permissions: Administration, Actions, Repository hooks, Secrets, and Variables, all read-only.
Metadata read is implicit. Variables access can return values; retain only the metadata needed by the check. Secrets access returns metadata, not secret values.

GitHub hides ruleset bypass actors without ruleset write access. Record those checks as unverified; do not request write access to complete an audit.
See the [ruleset API](https://docs.github.com/en/rest/repos/rules#get-a-repository-ruleset).

If an audit needs to create an alert issue, use the PR bot separately. The audit App must remain read-only.
