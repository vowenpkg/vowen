# Comment quality

## Mission

Find comments whose checkable claims may contradict the attached code. Treat semantic results as review leads.

## Method

Run `pnpm run review:comments --dry-run --json` to inspect eligible units. Use the typed adapter only after privacy scanning succeeds.

Verify each contradiction against the cited code before converting it to a quality finding. Never convert redundancy or an unverified candidate.

## Output

Report the path, span, bounded evidence identifiers, model status, and verification state. State incomplete coverage before candidates.

## Skip

Skip when the provider is unavailable, privacy scanning fails, the extractor falls back with uncertain attachment, or the operation budget ends.
