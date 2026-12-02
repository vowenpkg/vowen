# vowen-drift-guard

PreToolUse guard. Blocks an Edit / MultiEdit / Write to a **root copy** of a
byte-controlled vowen path, a `template/base/universal` mirror / optional entry, that
**would drift** from its resolved template source, pointing at
`template/base/universal/<path>` + the re-sync instead.

## Why

A vowen-controlled file is distributed to every member by two channels - the
GitHub-Release bundle and the commit sync - and both read the SAME canonical
source, `template/base/universal/<path>`. Editing the root copy drifts it from that source:
the next sync overwrites the edit, or the vowen ships a root copy that
silently disagrees with `template/base/universal` - the incident that shipped a stale
`release-github.yml` / `publish-npm.yml`. Full rationale:
[`vowen-controlled-drift`](../../../../../template/base/universal/docs/vowen/agents.md/vowen-controlled-drift.md).

## Scope

- Fires only when the post-edit text would actually DIFFER from the resolved
  template winner - an idempotent edit is never blocked.
- Never fires on a path under `template/` (the canonical source), on an
  EXPECTED / PRESET / native-handler path (content varies per repo), or in a
  member repo (no `template/base/universal` → that is no-vowen-fork-guard's job).
- Convention-scoped (`isVowenTarget`): stands down in a non-vowen clone.
- Belt scan:
  `.vowen/scripts/check/vowen-controlled-files-are-classified.mts` asserts
  every `template/base/universal` file is classified into a channel (Assertion A) and
  reports drifted root copies (Assertion B).

## Bypass

`Allow vowen-drift bypass` - rare; e.g. an intentional root-copy edit you
will fold back into `template/base/universal` in the same change.
