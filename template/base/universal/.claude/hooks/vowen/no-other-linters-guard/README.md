# no-other-linters-guard

A **Claude Code PreToolUse hook** enforcing the keel rule: **oxlint + oxfmt
only**. No ESLint, Prettier, Biome, dprint, or rome.

## Why

The keel standardized on oxlint (lint) + oxfmt (format). A stray ESLint /
Prettier / Biome config or dependency means two competing toolchains: divergent
style (e.g. Biome's double-quotes/tabs vs oxfmt's single-quotes/spaces), a second
lint config to keep in sync, and CI gates that check the wrong formatter. One
toolchain, enforced.

## What's blocked (edit-time)

1. **Foreign config files** - creating/editing a `biome.json(c)`, `.eslintrc*`,
   `eslint.config.*`, `.prettierrc*`, `prettier.config.*`, or `.dprint.json*`.
2. **Foreign packages in `package.json`** - adding `@biomejs/biome`, `eslint`,
   `@eslint/*`, `@typescript-eslint/*`, `prettier`, `dprint`, `rome`, or the
   `eslint-config-*` / `eslint-plugin-*` / `prettier-plugin-*` / `@<scope>/eslint-*`
   families to any dependency block.

## What's exempt

**Vendored upstream trees** - any path under `upstream/`, `vendor/`,
`third_party/`, `external/`, or a package dir ending `-upstream`. We never touch
upstream files, and upstream ships its own tooling (out of keel-tooling scope).

**Host-test deps (`keel.hostTestDeps`)** - a package whose code ADAPTS TO a
foreign tool (e.g. converts plugins into ESLint rules) legitimately needs that
tool installed to integration-test against. It declares the exemption
explicitly in its `package.json`:

<details>
<summary><b>hostTestDeps contract</b> - the <code>package.json</code> declaration plus the three conditions the allowance requires: exact name match, <code>devDependencies</code>/<code>peerDependencies</code> only, and no package script invoking the binary</summary>

```json
{
  "keel": { "hostTestDeps": ["eslint"] }
}
```

The allowance holds only while ALL of:

1. the dep name is listed in `keel.hostTestDeps` (exact match);
2. the dep lives only in `devDependencies` / `peerDependencies` - a runtime
   `dependencies` / `optionalDependencies` entry ships the tool to consumers
   and stays blocked;
3. no package script invokes the tool's binary (including via `npx` /
   `pnpm exec`) - running it makes it a lint/format gate, which is exactly
   what this rule forbids.

Foreign **config files stay blocked unconditionally** - host APIs used in tests
(ESLint `RuleTester` / `Linter`, Babel programmatic transforms) need no config
file. The contract + audit logic live in `_shared/foreign-linters.mts`, shared
with the committed-state check.

</details>

## Defense in depth

This guard is the **edit-time block**. It complements:

- `keel/no-eslint-biome-config-ref` - **reports** stale string refs to legacy
  tools in TS/JS source (lint rule).
- `scripts/vowen/check/linters-are-oxlint-oxfmt-only.mts` - gates **committed
  state** - a hard gate in `check --all`.

## Fix

Use the keel tooling: lint via the oxlint plugin + `.config/vowen/oxlintrc.json`,
format via `.config/vowen/oxfmtrc.json`. Point package scripts at
`oxlint -c .config/vowen/oxlintrc.json` / `oxfmt -c .config/vowen/oxfmtrc.json`.

## Bypass phrase

For a genuine one-off (rare), type `Allow other-linter bypass` verbatim in a
recent user turn, then retry.

## Wiring

In `.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Edit|Write",
        "hooks": [
          {
            "type": "command",
            "command": "node .claude/hooks/vowen/no-other-linters-guard/index.mts"
          }
        ]
      }
    ]
  }
}
```

## Cross-keel sync

Lives in `keel/template/.claude/hooks/no-other-linters-guard` and is
byte-identical across every keel repo. `scripts/sync-scaffolding.mts` flags
drift; `--fix` rewrites it.
