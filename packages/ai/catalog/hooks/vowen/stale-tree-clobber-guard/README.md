# stale-tree-clobber-guard

PreToolUse guard for staged modifications that remove at least ten lines and add no more than one quarter of that count. It blocks only when the staged blob matches an older version of the same path within forty commits.

The check uses Git content and history. It permits deletion-heavy refactors without a historical match. A commit pathspec limits the inspected paths.

Explicit revert commits, a revert in progress, validated vowen sync, and the squash sentinel are exempt. `Allow stale-tree bypass` authorizes an intentional rollback through the shared bypass protocol.
