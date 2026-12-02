---
name: trimming-bundle
description: Find unused bundled code paths and keep only stubs that rebuild and pass tests.
user-invocable: true
allowed-tools: Read, Edit, Grep, Glob, Bash(pnpm:*), Bash(node:*), Bash(rg:*), Bash(git status:*), Bash(git diff:*)
model: claude-haiku-4-5
effort: low
context: fork
metadata:
  internal: true
---

# trimming-bundle

Measure unused code in a rolldown bundle, then keep stubs only when the bundle shrinks and tests pass.

## Preconditions

- The repo builds a bundle with `.config/repo/rolldown.config.mts`.
- The config imports `createLibStubPlugin` from the vowen-provided `.config/repo/rolldown/lib-stub.mts`.
- The initial build and tests pass. Resolve missing vowen files through the sync before trimming.
- Skip bundles whose consumers depend on dynamic feature detection that stubbing would change.

## Procedure

1. Run `pnpm build`, `node .vowen/scripts/trimming-bundle/measure-bundle.mts --json`, and `pnpm test`. Record bundle bytes and the test result.
2. Read [identifying candidates](references/identifying-candidates.md) before selecting candidates. Search public source, transitive imports, and tests for each candidate. Reject candidates with reachable consumers.
3. Read [failure modes](references/failure-modes.md) before changing the stub pattern.
4. Run `node .claude/skills/vowen/trimming-bundle/lib/trim-loop.mts --repo <dir> --candidates <comma-separated-tokens> --dry-run --json` to review the candidate list.
5. Run the same command without `--dry-run`. The engine tests one candidate at a time and restores its own candidate edit when tests fail or the bundle does not shrink.
6. Review each outcome. Investigate `reverted-tests`; refine unmatched fragments for `reverted-no-shrink`. Record why each kept stub is unreachable at runtime beside the stub pattern.
7. Run the repo build, tests, lint, and type scripts. Report baseline bytes, final bytes, kept candidates, and verification results.

The engine owns only its candidate edits. Preserve other actors' work and edit vowen-owned plugins in the canonical template.
