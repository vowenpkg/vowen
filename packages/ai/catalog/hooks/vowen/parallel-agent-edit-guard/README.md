# parallel-agent-edit-guard

To intentionally edit a checkout that is not owned by this agent and is not the shared default branch, type `Allow agent worktree bypass` in a recent user turn.

PreToolUse guard for exclusive agent worktrees. A linked topic checkout admits only the durable harness and session identity recorded by its creator. Missing ownership is denied. Git author names, aliases, and expired leases do not transfer ownership.

The guard checks selected working directories, direct file tools, patch paths, and common shell path operations. Nested shell commands retain the trusted origin. Direct writes to Git metadata and the ownership record are blocked.

The resolved default branch is a shared landing target. Its changes are intended to land. Declared feature paths support coordination and do not gate individual edits. Primary-checkout inspection and canonical worktree creation and landing remain available.

This is a tool-admission check, not an operating-system sandbox. Arbitrary program behavior requires a separate isolation boundary.
