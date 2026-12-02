---
name: guarding-paths
description: Enforce one constructed path per concern; fix duplicated build, test, runtime, config paths.
user-invocable: true
allowed-tools: Task, Read, Edit, Write, Grep, Glob, AskUserQuestion, Bash(pnpm run check:*), Bash(pnpm run worktree:create:*), Bash(pnpm run check:paths:*), Bash(rg:*), Bash(grep:*), Bash(find:*), Bash(git:*)
model: claude-haiku-4-5
effort: low
context: fork
metadata:
  internal: true
---

# guarding-paths

**Mantra: 1 path, 1 reference.** A path is constructed exactly once; everywhere else references the constructed value. Re-constructing the same path twice is the violation. Referencing the constructed value many times is fine.

## Modes

| Invocation                 | Effect                                                     |
| -------------------------- | ---------------------------------------------------------- |
| `/guarding-paths`          | Full audit-and-fix on the current repo (default).          |
| `/guarding-paths check`    | Read-only audit; report violations; no fixes.              |
| `/guarding-paths fix <id>` | Fix a single finding from a prior `check` run, by index.   |
| `/guarding-paths install`  | Drop the gate + hook + rule + allowlist into a fresh repo. |

## Three-level enforcement

The strategy lives in three artifacts that ship together:

1. **CLAUDE.md rule**: the mantra and detection rules in plain language. Every vowen repo's CLAUDE.md carries `## 1 path, 1 reference`. Synced from [`_shared/path-guard-rule.md`](../shared/path-guard-rule.md).
2. **Hook**: `.claude/hooks/vowen/path-guard/index.mts` runs `PreToolUse` on `Edit` / `Write` of `.mts` / `.cts` files. Blocks new violations at edit time.
3. **Gate**: `pnpm run check:paths` runs canonicality, construction, inheritance, and normalization through `.vowen/scripts/check/paths-are-valid.mts`. `pnpm check` and preflight use the same runner. Every check runs after an earlier failure. Launch errors fail the aggregate.

The hook and gate share their stage / build-root / mode / sibling-package vocabulary via `.claude/hooks/vowen/path-guard/segments.mts`: a single canonical source. Adding a new stage segment or vowen package means editing one file; the two consumers can never drift on what counts as a build-output path.

This skill is the **audit-and-fix workflow** that makes a repo conform initially and validates conformance over time.

## Detection rules

The gate enforces six rules. The hook enforces a subset (A and B), since it sees only one diff at a time.

| Rule  | What it catches                                                                                                                                                                              | Where checked                                                     |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| **A** | Multi-stage `path.join(...)` constructed inline. Two or more "stage" segments (Final, Release, Stripped, Compressed, Optimized, Synced, wasm, downloaded), or one stage + build-root + mode. | `.mts` / `.cts` files outside a `paths.mts`. Hook + gate.         |
| **B** | Cross-package traversal: `path.join(*, '..', '<sibling-package>', 'build', ...)` reaching into a sibling's output instead of importing via `exports`.                                        | `.mts` / `.cts` files. Hook + gate.                               |
| **C** | Workflow YAML constructs the same path string in 2+ steps outside a "Compute paths" step.                                                                                                    | `.github/workflows/*.yml`. Gate.                                  |
| **D** | Comment encodes a fully-qualified multi-stage path string (e.g. `# build/dev/darwin-arm64/out/Final/binary`).                                                                                | `.github/workflows/*.yml`. Gate.                                  |
| **F** | Same path shape constructed in 2+ different files.                                                                                                                                           | All scanned files. Gate.                                          |
| **G** | Hand-built multi-stage path constructed 2+ times in the same Makefile / Dockerfile / shell stage.                                                                                            | `Makefile`, `*.mk`, `*.Dockerfile`, `Dockerfile.*`, `*.sh`. Gate. |

Comments may describe path _structure_ with placeholders (`<mode>/<arch>` or `${BUILD_MODE}/${PLATFORM_ARCH}`) but should not encode a complete literal path string. Violations in `.mts`, Makefiles, Dockerfiles, workflow YAML, and shell scripts are blocking; comments come second.

## Mode: audit-and-fix (default)

| #   | Phase         | Outcome                                                                                                                                                     |
| --- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Setup         | Create a temporary worktree from the local default branch.                                                                                                  |
| 2   | Audit         | `pnpm run check:paths --json > /tmp/paths-findings.json`; `pnpm run check:paths --explain` for human-readable.                                              |
| 3   | Fix loop      | For each finding, apply the matching pattern from [`reference.md`](reference.md). Re-run the gate after each fix. Stop when `pnpm run check:paths` exits 0. |
| 4   | Verify        | `pnpm check` + `zizmor` on any modified workflow.                                                                                                           |
| 5   | Commit + push | Per-rule commits, atomic. Push directly to `$BASE` for repos that allow it; PR for vowen-cli / vowen-sdk-js / vowen-registry.                               |
| 6   | Cleanup       | Remove only the reported worktree after its commits land. Preserve worktrees owned by other tasks.                                                          |

Worktree setup uses the shared creator and default-branch resolver:

```bash
pnpm run worktree:create paths-audit --agent <alias> --scope .vowen/scripts/check/paths-are-valid.mts --scope test/repo/unit/check/paths-are-valid.test.mts --branch=paths-audit
```

Use the reported absolute path under `os.tmpdir()`. Preserve existing worktrees at their current locations.

## Mode: check (read-only)

```bash
pnpm run check:paths --explain
```

Prints diagnostics without making edits. Exit 0 if every check passes, 1 if any check fails. `--json` returns one result with `data.checks`, including each check's name, exit code, stdout, and stderr. Useful for CI / pre-merge inspection.

## Mode: install (new repo)

Read [references/install.md](references/install.md) for the full 7-step checklist before scaffolding the gate into a repo that doesn't yet have it.

## Allowlisting a finding

Read [references/allowlisting.md](references/allowlisting.md) for the full `pathsAllowlist` mechanics before triaging a specific finding as an exemption.

## Commit cadence

- **Per-rule fix → its own commit.** Rule A fix in `packages/foo/` and Rule C workflow fix go in separate commits even when found in the same audit pass.
- **Re-run the gate before each commit.** A green `pnpm run check:paths` is the entry criterion.
- **Don't leave a partial fix uncommitted across phases.** Commit what's done on `chore/paths-audit-wip` if the audit gets interrupted.

Conventional commit shape: `fix(paths): rule A: extract foo build paths into scripts/paths.mts`.

## Tie-in with `scanning-quality`

`/scanning-quality` calls `pnpm run check:paths --json` as one of its sub-scans and surfaces findings in its A-F report. The full audit-and-fix workflow lives here. `scanning-quality` only _detects_ during periodic scans.

## Fix patterns

Per-rule fix templates (Rules A through G) plus the worked-example reference patterns from vowen-btm: [`reference.md`](reference.md). File scaffolding for `install` mode lives in [`templates/`](templates/).
