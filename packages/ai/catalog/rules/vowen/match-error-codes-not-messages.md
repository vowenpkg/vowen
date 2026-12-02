# Match error codes, not messages

When code branches on someone else's failure, key on the **error code**. A
code is an API the tool maintains. Its message is prose the next release
rewords, and a pattern matching wording rots silently.

## The rule

- **Codes first.** `ERR_PNPM_STAGE_REGISTRY_ERROR`, `E401`, `ENOENT`,
  `ERR_MODULE_NOT_FOUND`. Read the code from the tool's own source or docs,
  never from one log line you happened to see.
- **Error TYPES second**, when the failure arrives as a value you can inspect:
  `instanceof`, a `code` property, a discriminant field. An in-process throw
  gives you this; take it over any string test.
- **Messages LAST, and marked as such.** A CLI's stdout carries no error type,
  so when a tool gives neither a code nor a typed error, wording is the only
  signal left. Put those patterns after the code-keyed ones, and say in a
  comment that they are the fallback tier.
- **Never mix a code and prose in one pattern.** The prose alternate makes the
  whole branch look wording-dependent, and a reader cannot tell which half is
  load-bearing. Split them into two entries at their two tiers.
- **A missing signal is not a passing check.** Code that treats "I found no
  known error" as success turns a reworded message into a false green. Decide
  what an unrecognized failure means and say so explicitly.

## Why

The npm publish path matched `Unable to authenticate` and `Skipped OIDC` but
not `ERR_PNPM_STAGE_REGISTRY_ERROR` or `ERR_PNPM_FAILED_TO_PUBLISH` - the two
codes pnpm raises for exactly the failures it was written to catch. A staged
upload failed, the definitive-error detector found nothing it recognized, and
a speculative "a stale staged entry already exists" printed as the loudest
line in the log. That guess was wrong, and an earlier run of the same shape
had already sent two people after a stale stage that never existed.

Related: [`code-first-then-ai`](code-first-then-ai.md) - a deterministic signal
beats a heuristic, and a code is the most deterministic signal a tool offers.
