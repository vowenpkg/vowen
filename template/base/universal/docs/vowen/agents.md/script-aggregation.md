# Script aggregation

Use package commands from the repository root. Keep ordered operations in a shared `.mts` runner.
Use an explicit `&&` chain for a small ordered sequence.
Use pnpm's regexp command selection only for independent operations.
Do not use `npm-run-all`, `run-s`, or `run-p`.

## Command groups

The canonical command registry declares each group's operations.
Generated keel metadata supplies the runtime mapping. Do not maintain another command list in a runner.

| Group    | Check          | Fix            | Test implementation | Update tools      |
| -------- | -------------- | -------------- | ------------------- | ----------------- |
| build    | `check`        | `build`        | `build:test`        | `build:update`    |
| check    | `check`        | `check:fix`    | `check:test`        | `check:update`    |
| ci       | `ci:gates`     | `ci:fix`       | `ci:test`           | `ci:update`       |
| cover    | `cover`        | `cover:fix`    | `cover:test`        | `cover:update`    |
| format   | `format:check` | `format`       | `format:test`       | `format:update`   |
| lint     | `lint`         | `lint:fix`     | `lint:test`         | `lint:update`     |
| lockstep | `lockstep`     | `lockstep:fix` | `lockstep:test`     | `lockstep:update` |
| test     | `test`         | `test:fix`     | `test:test`         | `test:update`     |
| types    | `check:types`  | `types:fix`    | `types:test`        | `types:update`    |

Run each command through `pnpm run <command>`.
The test operation tests the group's implementation. The update operation updates its declared tools.
An operation is not another group. Do not add recursive aliases such as `fix:fix`.

## Repair execution

`fix` and domain repair commands select phases from `scripts/vowen/fix/`.
The runner acquires the repository fixer lock once. It runs repairs, builds, then verification.
A phase must not call another repair umbrella. Shared phase IDs prevent duplicate execution.
A failed repair remains a failure unless its declared verification succeeds.
Thrown errors remain failures. Lock contention returns exit code `75` without starting repairs.

The default scope contains modified files. `--staged` selects staged files, and `--all` selects all eligible owned files.
Explicit paths restrict repairs to those files. `--repo` selects repository health work. `--js` restricts JavaScript repair work.
`--no-ai` selects deterministic repairs. Conflicting scope selectors fail.
`--dry-run` reports the plan without repairs or repository extension imports.
`--describe` and `--help` explain the command. `--json` returns structured output; diagnostics use stderr.
Use exit codes to determine success. Do not infer success from log wording.

Repair commands do not raise test budgets, lower coverage thresholds, or upgrade dependencies.
Tool updates and budget allowances require their explicit commands and authorization.
`ci:fix` repairs and verifies locally. Only `--deliver --branch <branch>` requests remote delivery.
Use `ci:gates --remote` to check CI for the exact pushed revision without another delivery.
`ci:gates` runs all local phases by default. CI jobs select a `--stage`, and coverage jobs pass their shard count.
Gate phases report start and result status. Remote waits report progress every 30 seconds. The runner keeps automatic agent and GitHub Actions reporters and sends progress to stderr with `--json`.

## Repository repairs

An optional `scripts/repo/fix/index.mts` exports typed registrations.
The keel loader imports this entry during execution. It does not scan the directory for executable files.
A missing entry is valid. A malformed entry or import failure is an error.
Dry-run reports the entry path without loading its code.

```ts
import { repairProjectMetadata, verifyProjectMetadata } from './metadata.mts'
import type { RepoFixStep } from '../../vowen/fix/repo.mts'

export const fixSteps: RepoFixStep[] = [
  {
    id: 'repo:metadata',
    phase: 'repair',
    files: ['package.json'],
    run: repairProjectMetadata,
  },
  {
    id: 'repo:metadata-check',
    phase: 'verify',
    files: ['package.json'],
    verifies: ['repo:metadata'],
    run: verifyProjectMetadata,
  },
]
```

Callbacks receive the selected context and files. They return an exit code and preserve the requested scope.
Repository registrations cannot suppress keel checks or invoke the repair umbrella recursively.
Keep implementation files under `scripts/repo/fix/`. The keel pack does not overwrite them.

## Enforcement

`scripts/vowen/check/command-groups-are-wired.mts` checks the command registry and operation wiring.
The check runs through the check umbrella.
The cascade package-script check rejects `npm-run-all`, `run-s`, and `run-p`.
