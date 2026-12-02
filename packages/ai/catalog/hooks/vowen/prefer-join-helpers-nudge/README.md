# prefer-join-helpers-nudge

**Type:** PostToolUse hook (NUDGE - informational, never blocks).

## What it does

Watches an Edit or Write for a comma-join that renders a list for a person to
read: `.join()`, `.join(',')`, or `.join(', ')`. It names `joinAnd` and
`joinOr` from `.vowen/scripts/arrays/join.mts`.

A bare join renders "a, b, c", which is a data dump. `joinAnd` renders
"a, b, and c" and `joinOr` renders "a, b, or c" - locale-correct, with the
Oxford comma. Both also get the cases a plain join gets wrong: two items
should read "a and b", and one item should read "a".

Every other separator passes untouched, because they are not prose.
`.join('')` builds a string, and `'\n'`, `'/'`, or `'\t'` is a wire format, a
path, or a column.

## Choosing the conjunction

Ask what the list means to the reader.

`joinAnd` when EVERY item applies. The reader has to act on all of them:

- missing platforms, missing files, absent lockfile importers
- failed sub-checks, members that did not land, unmet stages
- uncovered lines, unclaimed npm names, anti-vowen deps, dropped shas

`joinOr` when the reader PICKS one. The list is a menu:

- known sync targets, valid repo types, valid build runtimes
- allowed scopes, stage ids, publish channels
- the config filenames a member may carry

## When the list is data, not prose

Data takes a serializer, not a conjunction.

- **A diagnostic field** renders with a serializer, not a hand-rolled comma
  join. `deps=["a","b"]` is a field a reader scans; `deps=[a, b, and c]` puts a
  sentence inside one.

  `JSON.stringify(value)` covers a flat array of strings, and
  `JSON.stringify(value, null, 2)` indents once one line scrunches.

  `util.inspect(value, { breakLength: 80, depth: null })` is the stronger tool
  and worth reaching for whenever the value is richer than that. It renders a
  `Map` and a `Set` as themselves rather than as `{}`, survives a circular
  reference that makes `JSON.stringify` throw, keeps `undefined` and a symbol
  key visible, and `breakLength` decides one line versus wrapped instead of
  forcing the choice up front.

### Color is opt-in, and nothing detects it for you

`util.inspect` does NOT auto-detect a color-capable stream.
`util.inspect.defaultOptions.colors` is `false`, and a bare `inspect()` emits
no escapes even on a TTY. Measured on Node 26.

So never hardcode `colors: true`. Diagnostic output gets piped into a log, a
CI annotation, and a captured fixture, and an escape sequence in any of those
is corruption a reader has to mentally strip.

Resolve support instead of assuming it, and know what your resolver keys on.
vowen-lib's `logger/colors` `getYoctocolors()` honors `NO_COLOR`, but it keys
on `TERM` rather than on `isTTY`, so it still paints into a pipe when `TERM`
is set. When the target is a file or a captured stream, gate on the stream
itself: `process.stdout.isTTY && process.stdout.hasColors()`.

- **A wire format** keeps its exact separator. The GHCR manifest `Accept`
  header joins media types with `', '`, and an Oxford comma there corrupts
  content negotiation.

## Why a nudge and not a lint rule

This shipped first as an oxlint rule at "error". It flagged 355 files.
Comma-joining is this codebase's established idiom, so a blocking gate would
have demanded a 355-file exemption list. That is not a burn-down. It is an
admission that the gate does not fit the tree it runs on.

The choice between "and" and "or" is also semantic. It says whether the list
means all of these or any one of these, so no autofix can settle it.

A reminder at the moment of writing carries the right weight. It reaches the
author, who knows which conjunction is true, and it costs nothing when a plain
join was the correct call.

## Bypass

None - it only prints informational text and cannot block or mutate anything.
