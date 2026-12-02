# dirty-worktree-stop-guard

Stop guard for eligible uncommitted changes in the current checkout, including linked worktrees. It reads Git state without inferring individual file owners.

Generated paths and conflict state are excluded from the ordinary completion check. Explicit holds, urgent stops, and commits in progress keep their dedicated handling. The shared default branch contains work intended to land.

`Allow dirty-worktree bypass` permits an explicit exception through the shared bypass protocol.
