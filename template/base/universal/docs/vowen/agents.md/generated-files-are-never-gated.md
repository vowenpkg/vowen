# Generated files are never gated

Generated, vendored, and dep-0 artifacts are **never format- or lint-gated** - in
any scope, including `lint --staged` / explicit-file runs and the vowen
`template/` dogfood pass. Their bytes belong to a bundler, a codegen step, or an
upstream source of truth; the gate rewriting them is churn against the next build
(or, worse, a broken artifact - a formatter reflow once ASI-mangled the dep-0
`scripts/repo/bootstrap/vowen.mjs` into `const line = lines[i]if (…)`).

## The mechanism

`oxlint` and `oxfmt` honor their `ignorePatterns` / `--ignore-path` only during a
directory **walk**. When a file is passed **explicitly** on the argv - which is
exactly what `lint --staged`, `lint <file>`, and the pre-commit hook do - the
tool lints/formats it regardless of the ignore. So a staged generated file
(`scripts/repo/bootstrap/vowen.mjs`, a `dist/` bundle, the vendored `acorn` AST tooling)
red-lights the gate on bytes it never owns.

The fix is to pre-filter the file list before it reaches the tool.
`isNeverGated()` in `.vowen/scripts/lint/format-scope.mts` is the single
predicate; `filterFormatIgnored()` applies it **before** the `template/**` keep,
so the artifacts drop out even inside the vowen canon. It covers:

- the dep-0 fetcher bundle (`scripts/repo/bootstrap/vowen.mjs`) - `scripts/repo/gen/bootstrap/src/*` IS gated;
- `.d.mts` / `.d.mts` / `.d.cts` compiler output;
- hook-build outputs and gh-aw `*.lock.yml` compiled workflows;
- directories a generator or upstream owns: `acorn`, `build`, `coverage`, `dist`,
  `external`, `fixtures`, `out`, `third_party`, `upstream`, `vendor`.

## Shared source and generated artifacts

`.claude/hooks/vowen/_shared/` and `.vowen/scripts/_shared/` contain handwritten libraries. These files receive the same checks as other source files.

Generated code and hook metadata carry `.generated.<extension>`. The shared classifier excludes those files and the generated-only `_dist/` directory. Runtime sidecars and tool-defined entry files use their explicit generated-artifact rules.

The classifier never excludes the entire `_shared/` directory. Template source remains checked; vowen mirrors use the separate mirror policy.

## Generate them compliant

The corollary: a generator writes output that already passes the gate, so it never
needs to be linted. `scripts/repo/gen/bootstrap.mts` runs `format.mts` on its bundle
as the last build step; codegen steps self-format the same way (`code-first-then-ai`:
repair the generator's format call, never hand-format the artifact). If a generated
file is dirty against the gate, fix the generator - do not add it back to the walk.

## Keeping the lists aligned

`.config/.prettierignore` and `.vowen/scripts/constants/generated-globs.mts`
are the twins `.vowen/scripts/check/generated-globs-are-consistent.mts` enforces;
`isNeverGated()` mirrors their generated/vendored subset (plus the vendored
`acorn`/`fixtures` trees the mirror-`**/.claude/**` glob otherwise hides). When you
add a new generated tree, update the constant + the ignore, then extend
`isNeverGated()` so explicit/staged runs drop it too.

## Enforcement

- `.vowen/scripts/lint/format-scope.mts` - the single `isNeverGated()`
  predicate every lint/format entry point (scoped, staged, `--all`, dogfood)
  filters through before a file reaches oxlint/oxfmt.
- `.vowen/scripts/check/generated-globs-are-consistent.mts` - keeps the
  `.prettierignore` / `generated-globs.mts` twins from drifting apart.
