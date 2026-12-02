# Module naming

Vowen/vowen-lib source modules are **concise NOUN names that group the related functions for a domain** - not one-method-per-file, and never named after the verb phrase of the single function they hold.

## The rule

- A module file's name is the **domain noun**: `manifest.mts`, `exports.mts`, `tarball.mts`, `normalize.mts`, `validation.mts`.
- Related functions for that domain live **inside** it. `manifest.mts` holds `createPackageJson`, `fetchPackageManifest`, `fetchPackagePackument`, and `trimPublishManifest` - all reachable through that module's single `exports` entry (`./packages/manifest`).
- A new helper **extends an existing related module** rather than spawning its own file. Add `trimPublishManifest` to `manifest.mts`; do not create `trim-publish-manifest.mts`.

## What's wrong with verb-phrase files

`trim-publish-manifest.mts`, `create-release.mts`, `generate-notes.mts`, `fetch-packument.mts` each:

- fragment one domain across a dozen tiny files,
- multiply the hand-maintained `exports` map (one entry per file),
- bury the noun a reader is actually scanning for under an action verb.

Grouping by noun keeps the public surface small and the related code co-located.

## Directory names and repeated prefixes

Use singular directory names by default: `build/`, `test/`, `fixer/`, `cover/shard/`, and `onboard/stage/`. Several files in a directory do not make its name plural. Preserve a different spelling when an external tool requires it.

Repeated domain prefixes indicate a possible directory boundary. For example, `stage-preflight.mts`, `stage-publish.mts`, and `stage-report.mts` can become `stage/preflight.mts`, `stage/publish.mts`, and `stage/report.mts`. Group files by their shared responsibility. A common verb alone does not establish that responsibility.

`.vowen/scripts/check/filename-prefixes-are-grouped.mts` flags new or expanded groups of at least three sibling JavaScript or TypeScript modules. Declaration companions count with their implementation. Generated output and duplicate vowen mirrors do not count. Registered check entrypoint names retain their assertion naming contract.

The check reports affected files, a candidate directory, and destination collisions. Review the candidate and choose a singular domain name. Do not derive that name by blindly removing a final `s`. Move sources, imports, commands, tests, and distribution references together, then rebuild and verify the affected artifacts.

The normal gate compares against a Git baseline. `--audit` reports existing groups for planned cleanup. `--json` emits structured findings for a helper script or skill. The check reports its baseline and fails when it cannot resolve the required history. It performs no renames. This policy uses a check; it adds no hook or lint rule.

## Command names

Package script names use colon-separated domain segments. A direct executable named `mcp/reset.mts` maps to `mcp:reset`. Omit implementation details from the command name. Add a suffix only for a distinct operation.

**Why:** the command names the capability; `run.mts` names its entrypoint.

`.vowen/scripts/check/script-paths-resolve.mts` rejects redundant `:run` and `-run` suffixes when a script directly invokes its domain's default entrypoint. The existing paths check scans member manifests and canonical script registrations. Commands that select another operation through arguments retain their operation names.

## Enforcement

`.vowen/scripts/naming/module.mts` owns the filename classifier. The edit hook and `.vowen/scripts/check/source-module-names-are-domain-nouns.mts` use it. The registered paths check rejects bad names in tracked authored TypeScript modules under `src/`, including generator source under `scripts/repo/**/src/`. It runs in `pnpm run check --all`; it adds no commit or push hook.

**Why:** creation hooks do not inspect existing filenames, shell moves, or changes made outside an agent session. The check keeps the same rule active in CI.

The check is silent on success and supports `--json` and optional path scopes. A failed Git inventory fails the check. Generated and vendored paths, tests, and declaration companions (`.d.ts` and `.d.mts`) are exempt. GitHub workflow and action discovery filenames retain their tool contracts. Fix a finding by moving the source, its imports, and matching tests together.

`module-noun-name-guard` (PreToolUse Write, vowen-scoped) blocks **creating** a new `src/` module whose filename is a kebab phrase **led by an action verb** (`trim`, `create`, `fetch`, `generate`, `make`, `get`, …).

- **Single-word names are always allowed** - a one-word verb like `normalize` reads as the domain itself.
- **Predicate prefixes are allowed** - `is-`, `has-`, `can-`, `should-` are not treated as action verbs.
- **Creation-only hook** - the edit hook permits existing files. The registered check also inspects existing tracked names.
- Exempt structural stems: `index`, `types`, `constants`, `primordials`; tests own their own `<module>.test.mts` naming.

Bypass a deliberate exception with `Allow module-noun-name bypass`.
