# no-subagent-publish-guard

**PreToolUse (Bash): blocks remote publication from identified subagent turns.**

Workers can test and sign local commits in their own worktrees. They report the
commit and verification results to the parent for review and landing. This guard
blocks `git push` and GitHub PR, issue, or release creation through direct `gh`
commands, REST POST requests, and GraphQL mutations.

## Detection

`mostRecentAssistantIsSidechain` identifies an inline Task subagent when the
latest assistant turn has `isSidechain:true`. Parent turns pass. A background or
Workflow call that supplies the parent's transcript cannot be identified by this
marker. Delegation prompts must still assign remote publication to the parent.

Checkout ownership is enforced separately by `parallel-agent-edit-guard`.

## Bypass

`Allow subagent-publish bypass` permits an explicitly delegated publication step.

## Test

```sh
pnpm test test/repo/integration/hooks/no-subagent-publish-guard.test.mts
```
