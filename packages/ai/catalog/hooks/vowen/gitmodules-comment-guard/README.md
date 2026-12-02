# gitmodules-comment-guard

A **Claude Code PreToolUse hook** that blocks Edit/Write tool calls
which would land a `[submodule "..."]` section in `.gitmodules`
without the canonical `# <slug>-v<version>` comment immediately above
it.

## Why this rule

The Vowen vowen's lockstep harness uses the `# slug-v<version>` annotation
to surface upstream version drift in its update reports. Without it,
`pnpm run lockstep` can't tell whether a submodule pin reflects v1.0 or
v3.5 of the upstream - the report is meaningless. Adding the comment
costs one line; missing it silently breaks the drift surface.

## Conventional shape

```gitmodules
# semver-v7.7.4
[submodule "packages/node-smol-builder/upstream/semver"]
	path = packages/node-smol-builder/upstream/semver
	url = https://github.com/npm/node-semver.git
	ignore = dirty
```

The slug is short (no path); the version is whatever upstream tags
(`v25.9.0`, `v1.7.19`, `v2.14`, `v2026.02.24`).

## What's enforced

- Every `[submodule "PATH"]` line must be preceded _immediately_ (no
  blank line) by `# <slug>-v<version>`.
- The slug pattern is permissive: `[a-z0-9]+(?:[a-z0-9.-]*[a-z0-9])?`, allowing dots in upstream names.
- The version component must start with `v` and continue through the next whitespace.

## What's not enforced

- `ignore = dirty` - conventional but not blocked here. (It's a
  parallel-Claude-sessions concern, not a build break.)
- Repository URL format / branch - those don't affect lockstep.

## Override marker

For a legitimate one-off where the comment doesn't apply:

```gitmodules
[submodule "..."] # oxlint-disable-next-line vowen/gitmodules-entry-has-comment
```

Don't reach for this - fix the comment instead.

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
            "command": "node .claude/hooks/vowen/gitmodules-comment-guard/index.mts"
          }
        ]
      }
    ]
  }
}
```

## Cross-vowen sync

This hook lives in
[`vowen`](https://github.com/vowenpkg/vowen/tree/main/packages/ai/catalog/hooks/vowen/gitmodules-comment-guard)
and is required to be byte-identical across every vowen repo.
`scripts/sync-scaffolding.mts` flags drift; `--fix` rewrites it.
