# npm anti-bot rhythm

npmjs.com can require an attended challenge. Vowen's dedicated npm workflows use Browse with an explicit human handoff and keep credentials under operator control.

## Challenge handling

A workflow that reaches a challenge pauses. The operator completes verification in the paired Chrome session. The script resumes only after Browse confirms the human handoff continued and the workflow re-reads the target state.

The driver does not blind-retry a live challenge. Cancellation, timeout, an unreadable page, or failed verification stops the operation. Each write remains limited to its exact package, account, and approved change, with post-write verification.

## Release boundary

The release pipeline reports an npm auth gate when staged state is unauthenticated. `.vowen/scripts/npm/auth/run.mts` owns npm-versus-pnpm selection. Browser authentication uses `--auth-type=web`; secrets never enter argv, files, pipes, logs, or browser action results.

Staged tarball reads, trusted-publisher changes, organization changes, and account inventory use dedicated scripts. Every mutation verifies its saved state. An uncertain mutation returns an unknown effect and must not be retried automatically.
