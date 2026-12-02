# task-scope-guard

Keeps verification within the scope you requested. The PreToolUse hook checks shell commands before broad verification runs.

When the conversation explicitly limits the task, the hook blocks `pnpm run cover`, `pnpm run ci:gates --remote`, and all-scope test, check, fix or lint commands.
Focused checks remain available. The restriction ends when you authorize broader verification.

The hook reads task scope from the transcript through `_shared/task-scope.mts`.
It also inspects commands wrapped in `bash`, `sh` or `zsh`.
No bypass phrase is required to expand the task. Your instructions define its scope.

See `test/repo/unit/hooks/task-scope-guard.test.mts` for the command and transcript cases.
