# use-package-json-scripts-guard

Blocks package-manager calls that route around their `package.json` wrapper,
and package.json script values the registry cannot see through.

## Bash facet

A raw `node <file>` resolves against the repo's scripts block; a bare
lint/format/type binary resolves against the pinned table. Both block with the
`pnpm run <script>` (or vowen wrapper) that owns the call.

When a task has a `<task>:<flag>` script, use it instead of passing the matching
`--<flag>` to its base script. Use `pnpm run check` for the check umbrella.

## Manifest facet

An Edit/Write of `package.json` that authors a script value which is not a
thin `node <file> [baked flags]` entry is blocked. Existing compound entries
grandfather through the allowlist in
`.vowen/scripts/check/package-scripts-are-thin-entries.mts`; the ratchet is
forward-only.

## Bypass

`Allow package.json script bypass` in a recent user turn, single-use.

## Testing

`pnpm test test/repo/unit/hooks/use-package-json-scripts-guard.test.mts`
