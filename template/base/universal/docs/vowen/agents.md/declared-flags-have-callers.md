# declared-flags-have-callers

## What counts as a caller

A flag counts as **called** when a corpus file references one of the script's
invocation names AND the flag token, matched at line level or (for `.mts`
callers) as a string literal in a spawn array. The corpus covers:

- Fenced code blocks in `docs/**/*.md`
- Vowen hooks under `.claude/hooks/vowen/**/*.mts`
- GitHub Actions workflows under `.github/workflows/*.yml`
- Other scripts under `scripts/**/*.mts` and `scripts/repo/**/*.mts`
- `package.json` script bodies

Prose mentions and the defining script's own unit tests do **not** count as
callers.

## Escape-hatch exemptions

A flag is exempt from the audit when either condition holds:

1. **Doc exemption** - any `docs/vowen/agents.md/*.md` or
   `docs/repo/agents.md/*.md` file mentions the flag in backticks AND names
   one of the script's invocation forms. Example: `--branch` in
   `ci:gates --remote` is documented in
   `docs/vowen/agents.md/push-policy.md` and is never reported.

2. **Inline annotation** - the defining script contains a
   `manual-flag: --<name>` comment. The `--json` output lists every exempt
   flag with its `reason` (`'doc'` or `'annotation'`) and `source` so
   annotations stay reviewable, never silent.

## Use

- Check script: `.vowen/scripts/check/declared-flags-have-callers.mts`
- Run on demand with `--json` to inspect an inventory of flags without a
  detected repository caller. This inventory does not determine whether an
  operator-facing CLI option is useful.
- Vowen-only: self-skips on member checkouts (no `template/base/universal`).
