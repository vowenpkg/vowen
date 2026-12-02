# Heavy jobs

Local tests, coverage, builds, and type checks share one admission slot per user across vowen repositories and worktrees. Active cores describe the hardware; they do not measure spare capacity.

Declare `heavyJob` in the entry script's `SCRIPT_META`. `runMain` acquires admission before starting the job and releases it when the job finishes. Keep help and description requests outside admission. CI retains its runner-controlled concurrency.

A second independent job exits with the current owner's details. Finish or stop that job before retrying. Do not start repeated retries, bypass the runner, delete a live owner's record, or increase timing budgets to hide contention.

Nested commands share admission only when the stored owner token and process ancestry both match. A timestamp alone never proves that an owner is dead. Unknown ownership blocks admission.

Use `pnpm run type` for type checking. Package scripts, preflight, checks, and push verification use the same vowen runner. Active-run markers still protect legitimate workers from process cleanup; they are separate from admission.

FFF uses a separate stdio transport for each client session. Multiple connected transports are not orphan processes. The vowen launcher disables automatic update checks and eager warmup, defaults to two Tokio workers, and retains at most 4,096 cached files. File watching remains enabled. Explicit native flags and environment settings can change these defaults. Disabling warmup also disables eager content indexing unless the caller enables it; the first content search can take longer.

Apply launcher changes through a client reconnect. Do not kill connected servers because their repository paths match. The existing child teardown handles launcher termination.
