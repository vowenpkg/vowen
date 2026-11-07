# npm anti-bot rhythm

npmjs.com can require an attended challenge. Keel npm tools use bounded browser bridge actions and keep credentials under operator control.

## Challenge handling

A write that reaches a challenge pauses. The operator completes one challenge in the owned task window. The driver selects npm's cooldown option through the bounded `npm.approval.cooldown` action and verifies the result before later writes continue.

The driver does not blind-retry a live challenge. Cancellation, timeout, an unreadable page, or a failed verification stops the operation. The task window remains open until explicit completion, cancellation, or timeout, then cleanup must be confirmed.

## Release boundary

The release pipeline reports an npm auth gate when staged state is unauthenticated. `scripts/vowen/npm/auth/run.mts` owns npm-versus-pnpm selection. Browser authentication uses `--auth-type=web`; secrets never enter argv, files, pipes, logs, or browser action results.

Staged tarball reads, trusted-publisher changes, organization changes, and account inventory use their own typed bridge actions. Every mutation verifies its saved state. An uncertain mutation returns an unknown effect and must not be retried automatically.
