---
name: auditing-api-surface
description: Audit package exports for dead, internal-only, or weakly-consumed subpaths before pruning.
user-invocable: true
allowed-tools: Read, Grep, Glob, Bash(node:*), Bash(rg:*), Bash(git:*), Bash(gh:*)
model: claude-haiku-4-5
context: fork
metadata:
  internal: true
---

# auditing-api-surface

Audit the active repository's package exports before removing public API. Report candidates without deleting exports.

## Procedure

1. Read the active repository's `package.json` name and export map.
2. Search its source and tests for each exported subpath. Match the package name and any declared `-stable` alias.
3. Inspect declared installed dependencies and versioned remote consumer evidence. Record the package version or source revision for each observation.
4. Keep captured consumer reports inside the repository or an explicit input directory. Do not search neighboring checkouts.
5. Record unavailable consumers as unverified. Missing evidence does not prove that an export is unused.
6. Write the report to `.claude/reports/api-surface-audit.md`. Include the inspected exports, consumer coverage, source revisions, and verification limits.

Run repository searches from its root:

```bash
rg '@fleet/<pkg>(-stable)?/<subpath>' . --glob '!**/node_modules/**' --glob '!**/.claude/worktrees/**'
```

Run the audit with a captured evidence file inside the active repository:

```bash
node .claude/skills/vowen/auditing-api-surface/lib/audit-api-surface.mts --report --evidence .claude/reports/consumer-evidence.json
```

The JSON document names `package` and a `consumers` array. Each consumer record contains `repo`, a full commit SHA in `revision`, and imported export names in `subpaths`. Subpaths omit the package prefix and leading `./`. Capture the complete import inventory at the stated revision. An empty list asserts that this consumer has no matching imports. Missing consumer records remain unverified.

The report includes each supplied revision. Run an audit for another repository in that repository's session.

## Classifications

| Class             | Evidence                                                                  | Action                                                      |
| ----------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `dead`            | No references were found within the complete declared audit scope.        | Review the export before removal.                           |
| `single-consumer` | One external consumer uses the export.                                    | Review whether that consumer should own the implementation. |
| `internal-only`   | The package uses the export, but the inspected external consumers do not. | Check whether public access is required.                    |
| `consumed`        | Multiple external consumers use the export.                               | Preserve the required public contract.                      |
| `unverifiable`    | Required consumer evidence is missing.                                    | Obtain that evidence before deciding.                       |

Classify subpaths separately from named symbols. A used symbol does not prove that every symbol in its module is used. Confirm each removal candidate against the recorded evidence and the package's compatibility requirements.
