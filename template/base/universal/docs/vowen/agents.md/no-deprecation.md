# No deprecation: delete, don't deprecate

The vowen does not deprecate. There is **no `@deprecated` marker, no legacy
fallback, no back-compat alias** kept "until consumers migrate." When a thing is
replaced or removed, it and every one of its call sites go in the same change.

## The rule

- **Aim at the smallest coherent design that represents the product today.**
  Not the product plus its history. If a shape only makes sense as a record of
  what the code used to be, it is not part of today's design.
- **Obsolete code, schemas, APIs, configuration, aliases, and transitional
  paths come out directly.** "Transitional" describes a path that was always
  meant to end; ending it is the work, not a follow-up.
- **Never add a shim, a dual-read or dual-write path, or a data-preserving
  backfill on your own initiative.** These are real techniques for a real
  migration with real external consumers. The vowen has neither, so they enter
  the tree only when the user asks for them by name.
- **An internal interface is not a public compatibility contract.** A function,
  type, or module boundary inside the repo owes nothing to a future caller.
  When it changes, its callers AND its tests change in the same commit.
- **Delete and rewire in the same change.** Replacing `foo` with
  `bar`? Delete `foo`, update every `foo` call to `bar`, done. Do not leave `foo`
  in place wearing a `@deprecated` tag that forwards to `bar`.
- **No `@deprecated` / `@obsolete` markers.** A deprecation annotation is a
  promise to delete later that never gets kept, so it accretes. If it's deprecated,
  it's deletable now.
- **No legacy fallback.** Don't keep an old code path "in case": no
  `if (oldShape) { … } else { … }` retained purely to tolerate a format you've
  stopped producing, no `.config/<old>` fallback for a config you've fully
  relocated. Migrate 100%; delete the old path.
- **No back-compat alias.** Don't keep `export const OldName = NewName` or an
  empty `export const SHARED_X = []` "retained only for importers that still
  spread it." Update the importers and delete the alias. An empty-array alias
  spread is a no-op the caller can drop outright.
- **The comment states the present.** Don't narrate the removal at the deletion
  site ("used to be X", "replaced the old Z"). That's the
  `no-removal-comment-nudge` rule. Describe what the code IS.

## Enforcement

- `vowen/no-deprecation` (oxlint) fires on the machine-checkable signal: a
  `@deprecated` (or `@obsolete`) annotation in a comment. It matches the
  annotation FORM only, a line whose first non-comment token is the tag
  (`* @deprecated`, `// @deprecated`, `/** @deprecated */`), so an inline prose
  mention of the word in a doc does not trip it. Report-only:
  removing deprecated code + rewiring its callers is not a mechanical autofix.
- Test files (`*.test.*`) are exempt: fixtures legitimately embed the marker.
- The broader "no legacy fallback / no alias" half is doctrine, not a lint rule:
  a fallback branch or an alias export is too semantic to flag precisely without
  drowning in false positives on the words "legacy"/"alias"/"fallback." Enforced
  by review against this doc and the CLAUDE.md bullet.

## Bypass

`// oxlint-disable-next-line vowen/no-deprecation` on the offending line, reserved for
the rare case of a comment quoting an upstream API's own `@deprecated` tag
verbatim. Deprecating vowen code is never a valid reason.

## Adoption and migration

Forward-only applies after adoption; it does not prohibit bringing an existing
non-Vowen project into Vowen. Vowen may provide first-time setup, import, and
migration paths that move that project to the current Vowen design. Once a
project is Vowen-managed, changes deliver the current design directly. Vowen
does not provide migrations between Vowen versions or preserve the previous
Vowen shape for an upgrade window.

## Why

A deprecation marker is deferred deletion, and deferred deletion is
never-deletion: the marker outlives the migration, the "legacy" branch calcifies
into load-bearing, the alias gets new call sites. Vowen and projects that adopt
it use forward-only updates after adoption; they do not maintain back-compat
windows or backports. First-time adoption from a non-Vowen project remains
supported. There are no Vowen-to-Vowen upgrade migrations. Sync delivers the
current design, so delete the thing, fix the callers, and ship the change. (Incident: an
empty `SHARED_SKILL_FILES` alias was kept `@deprecated` "until consumers stop
spreading it". The consumers spread an always-empty array, a no-op; deleting the
export and dropping the spreads was the whole migration.)

**Why delete beats `@deprecated` for agent-readability.** A coding agent navigates by grep and reuses whatever it finds. A `@deprecated` marker is still a grep hit an agent will surface and adopt. The marker is a comment, not a compile error. Deleting the thing removes the hit entirely, so no future agent or human can mis-adopt it. This is the vowen's answer to "legacy code gets discovered and used": there is no legacy to discover.
