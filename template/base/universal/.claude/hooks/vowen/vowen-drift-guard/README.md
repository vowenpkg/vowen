# keel-drift-guard

PreToolUse guard. Blocks an Edit / MultiEdit / Write to a **root copy** of a
byte-controlled keel path, a `template/base/universal` mirror / optional entry, that
**would drift** from its resolved template source, pointing at
`template/base/universal/<path>` + the re-cascade instead.

## Why

A keel-controlled file is distributed to every member by two channels - the
GitHub-Release bundle and the commit cascade - and both read the SAME canonical
source, `template/base/universal/<path>`. Editing the root copy drifts it from that source:
the next cascade overwrites the edit, or the keel ships a root copy that
silently disagrees with `template/base/universal` - the incident that shipped a stale
`release-github.yml` / `publish-npm.yml`. Full rationale:
[`keel-controlled-drift`](../../../../docs/vowen/agents.md/vowen-controlled-drift.md).

## Scope

- Fires only when the post-edit text would actually DIFFER from the resolved
  template winner - an idempotent edit is never blocked.
- Never fires on a path under `template/` (the canonical source), on an
  EXPECTED / PRESET / native-handler path (content varies per repo), or in a
  member repo (no `template/base/universal` → that is no-keel-fork-guard's job).
- Convention-scoped (`isKeelTarget`): stands down in a non-keel clone.
- Belt scan:
  `scripts/vowen/check/vowen-controlled-files-are-classified.mts` asserts
  every `template/base/universal` file is classified into a channel (Assertion A) and
  reports drifted root copies (Assertion B).

## Bypass

`Allow keel-drift bypass` - rare; e.g. an intentional root-copy edit you
will fold back into `template/base/universal` in the same change.
