# Match error codes, not messages

Code that branches on someone else's failure keys on the **error code**. A code
is an API the tool maintains. Its message is prose the next release rewords, so
a pattern matching wording rots without failing.

## Precedence

1. **Error code.** `ERR_PNPM_STAGE_REGISTRY_ERROR`, `E401`, `ENOENT`,
   `ERR_MODULE_NOT_FOUND`. Read it from the tool's own source or docs, never
   from a single log line you happened to see.
2. **Error type.** When the failure arrives as a value: `instanceof`, a `code`
   property, a discriminant field. An in-process throw gives you this.
3. **Message wording, marked as the fallback.** A CLI's stdout carries no error
   type, so when a tool offers neither a code nor a typed error, wording is all
   that is left.

## Rules

- Never mix a code and prose in one pattern. The prose alternate makes the
  whole branch read as wording-dependent, and a reader cannot tell which half
  carries the weight. Split them into two entries at their two tiers.
- Order the table so a code always wins over wording for the same line.
- Say in a comment that the wording tier IS the fallback, and why the failure
  it covers has no code.
- An unrecognized failure is not a pass. Decide explicitly what "no known
  error found" means, and never let it read as success.

## Where this bites

`registry/npm/publish-failure.mts` scans a captured CLI log, so it has no
error types at all - only codes and wording. `FAILURE_SIGNATURES` is the
canonical layout: pnpm's `ERR_PNPM_*` codes and npm's `E401`/`E403`/`E404`
first, then a marked wording tier for `Skipped OIDC` and
`Unable to authenticate`, which pnpm prints without a code.

## Why

The publish path matched `Unable to authenticate` and `Skipped OIDC` but not
`ERR_PNPM_STAGE_REGISTRY_ERROR` or `ERR_PNPM_FAILED_TO_PUBLISH` - the two codes
pnpm raises for the exact failures the detector exists to catch. A staged
upload failed, the detector recognized nothing, and a speculative "a stale
staged entry already exists" printed as the loudest line in the log. The guess
was wrong. An earlier run whose real failure was also an unmatched code had
already sent two people after a stale stage that never existed.

Related: [`code-first-then-ai`](code-first-then-ai.md),
[`error-messages`](error-messages.md).
