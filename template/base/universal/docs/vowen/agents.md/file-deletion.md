# File deletion

Use the local strict deletion helpers in `.vowen/scripts/fs/strict.mts`. The broader safe-deletion behavior described below may not have a Vowen-local implementation.

1. Prefer `strictDelete` and `strictDeleteSync` from `.vowen/scripts/fs/strict.mts`. For a target inside a directory the operation owns, pass that directory as `base`. The helper rejects the base itself and targets outside it. It also rejects empty targets and filesystem roots.
2. When strict deletion does not fit, use a safe deletion operation only if the repository provides one. Name the allowed directory and verify the helper's contract. Do not assume that a root is allowed.
3. Do not bypass the location guard. If a stricter helper rejects a target, investigate the target and operation instead of retrying with an unguarded deletion.

Use asynchronous deletion in asynchronous code. Use the synchronous equivalent when the surrounding code is synchronous. Delete only resources owned by the operation. The [test isolation practices](../testing/isolation.md) show fixture cleanup.

## Lint enforcement

`vowen/no-force-delete` reports unguarded deletion. Do not suppress this rule to bypass target validation.

Route direct filesystem deletion through the repository's guarded deletion operation. `vowen/prefer-safe-delete` reports direct filesystem calls. Review the target and choose strict deletion when its contract fits.
