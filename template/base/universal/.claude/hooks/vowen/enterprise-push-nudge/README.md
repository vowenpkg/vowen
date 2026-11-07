# enterprise-push-nudge

A **Claude Code PostToolUse hook** that fires after a `git push` rejected by the enterprise PR rule, and surfaces the supported temporary review property.

## Why this exists

Some example-org repos sit under an enterprise-level GitHub ruleset on `refs/heads/main` that rejects direct pushes because changes must go through a pull request. The supported keel property for a verified admin push is `temporarily-doesnt-touch-customers === "true"`. Workflow requirements remain with GitHub; the hook does not expose an Actions-security property or suggest changing it.

```
remote: - Changes must be made through a pull request.
```

The property enables direct push for routine cascade work. `canSkipReviewGate()` in `scripts/_shared/repo-properties.mts` reads it.

## What it does

1. PostToolUse on every `Bash` call.
2. Filters to commands matching `\bgit\s+push\b`.
3. Inspects `tool_response` for both `Repository rule violations found` and `Changes must be made through a pull request`.
4. On match: writes a stderr reminder to Claude with:
   - The property name + required literal-string value (`"true"`)
   - The current property value (queried via `gh api repos/{owner}/{repo}/properties/values`)
   - A link to the repo's properties page in the GitHub UI
   - A pointer to `docs/vowen/agents.md/push-policy.md` for full rationale

The hook **does not** modify the property or retry the push. The operator decides whether the bypass is appropriate for the current change set.

## Exit semantics

- Exit 0 with stderr message on match (informational, doesn't block).
- Exit 0 silent on any non-match path, including workflow-only rejections.
- Exit 0 silent on any internal error (fail-open - a bad hook deploy can't suppress legitimate push errors).

## When NOT to expect a reminder

- The push succeeded.
- The push failed for a workflow-only or other non-PR reason.
- The push wasn't actually `git push` (e.g. `gh push` or `git-lfs push`).
- The repo isn't under the Keel enterprise ruleset.

Generic "permission denied", workflow, or branch-protection failures don't trip it.

## See also

- `docs/vowen/agents.md/push-policy.md` - full rationale + operator flow.
- `scripts/_shared/repo-properties.mts` - `canSkipReviewGate()` implementation used by the cascade.
- `.claude/hooks/vowen/pr-vs-push-default-nudge/` - sibling hook for the reverse case (Claude opening a PR when direct push would have worked).
