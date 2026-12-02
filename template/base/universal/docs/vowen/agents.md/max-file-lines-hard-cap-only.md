# max-file-lines hard-cap-only

## What

The per-file exemption comment (the `vowen/max-file-lines` marker) exempts a file from the lint rule only past the 1000-line hard cap. A file in the soft band (501–1000 lines) remains actionable debt and is warned by the lint runner below the shared limit.

## Why

A categorized marker in the soft band is not an exemption. The lint runner counts soft-band files in scope and blocks when the shared tech-debt limit is reached.

## How to apply

**Over 500 lines, split along a natural boundary.** Common strategies:

- **Comment-heavy registries.** When bulk is per-entry prose or catalog comments, move the prose to `docs/vowen/agents.md/<topic>.md` with a one-line pointer inline. This honors the cap's "defer detail to docs" intent.
- **Dispatchers and state machines.** Extract themed sub-modules that return a delta or a handled signal. Keep shared mutable state in one owner file.
- **Tangled leaf helpers.** Use a one-directional DAG: `<module>-internal.mts` imported by `<module>-commands.mts` imported by `cli.mts`. Module-scoped imports are safe at runtime because nothing executes at load time.
- **Function and class clusters.** Group by domain, not by type. A file named for its contents is easier to split later.

When a file legitimately exceeds 1000 lines, the marker is allowed. Note: that covers a generated artifact, a spec table, or a genuine single cohesive unit. The category field must name WHAT the file is (`generated`, `spec-table`, `registry`), not a meta-label like `ok` or `exempt`. The reason field must state WHY it cannot be split.

## Enforcement

| Layer          | Surface                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------ |
| Lint rule      | `vowen/max-file-lines` blocks files past 1000 lines; the lint runner counts soft-band findings         |
| Edit-time hook | `.claude/hooks/vowen/no-blanket-file-exclusion-guard/` blocks bad-shape markers at write time          |
| Commit-time    | commit caps in the same hook set                                                                       |
| Docs           | [`file-size`](docs/vowen/agents.md/file-size.md) covers the full playbook including all split patterns |
