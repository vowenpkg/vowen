# check-new-deps

A **Claude Code hook** that runs whenever Claude tries to edit or
create a dependency manifest. It extracts newly added dependencies,
checks npm package URLs against the public malware API and other ecosystems
against the public PURL batch API, and **blocks** when malware is found.

> If you haven't worked with Claude Code hooks before: hooks are tiny
> scripts that run at specific lifecycle points. A `PreToolUse` hook
> like this one fires _before_ Claude calls a tool (here, `Edit` or
> `Write`). It can either allow the edit or block it with an explanation.

## What it does, step by step

1. Claude tries to edit `package.json` (or any other supported
   manifest).
2. The hook reads the proposed edit from stdin.
3. It detects the file type and extracts dependency names from the
   new content.
4. For an `Edit` (not a `Write`), it diffs new content vs. old, so
   only _newly added_ dependencies get checked - existing deps
   aren't re-scanned every time you bump an unrelated version.
5. It builds a [Package URL (PURL)](https://github.com/package-url/purl-spec)
   for each new dependency and checks it with the matching public API.
6. The outcomes are:
   - **Confirmed malware** → exit `2`. Edit is blocked,
     Claude reads the alert reason from stderr and either picks a
     different package or asks the user.
   - **No known malware** → edit proceeds.
   - **Unknown or unsupported** → audit as unknown; never report clean.

## Flow diagram

<details>
<summary><b>ASCII flow</b> - stdin intake, dependency diffing, PURL batches, and verdicts</summary>

```
Claude wants to edit package.json
        │
        ▼
Hook receives the edit via stdin (JSON)
        │
        ▼
Extract new deps from new_string
Diff against old_string (if Edit, not Write)
        │
        ▼
Build Package URLs (PURLs) for each dep
        │
        ▼
Call public malware-check API (up to 100 unique npm PURLs per request)
        │
        ├── Confirmed malware → EXIT 2 (blocked)
        ├── No known malware  → EXIT 0 (allowed)
        └── Inconclusive      → audit as unknown
```

</details>

## Manifest parsers

The hook can extract dependencies from these manifest formats. The public
malware API currently evaluates npm PURLs; other ecosystems are recorded as
unknown until the API supports their verdicts.

| File pattern                                       | Ecosystem      | Example                              |
| -------------------------------------------------- | -------------- | ------------------------------------ |
| `package.json`                                     | npm            | `"express": "^4.19"`                 |
| `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock` | npm            | lockfile entries                     |
| `requirements.txt`, `pyproject.toml`, `setup.py`   | PyPI           | `flask>=3.0`                         |
| `Cargo.toml`, `Cargo.lock`                         | Cargo (Rust)   | `serde = "1.0"`                      |
| `go.mod`, `go.sum`                                 | Go             | `github.com/gin-gonic/gin v1.9`      |
| `Gemfile`, `Gemfile.lock`                          | RubyGems       | `gem 'rails'`                        |
| `composer.json`, `composer.lock`                   | Composer (PHP) | `"vendor/package": "^3.0"`           |
| `pom.xml`, `build.gradle`                          | Maven (Java)   | `<artifactId>commons</artifactId>`   |
| `pubspec.yaml`, `pubspec.lock`                     | Pub (Dart)     | `flutter_bloc: ^8.1`                 |
| `.csproj`                                          | NuGet (.NET)   | `<PackageReference Include="..." />` |
| `mix.exs`                                          | Hex (Elixir)   | `{:phoenix, "~> 1.7"}`               |
| `Package.swift`                                    | Swift PM       | `.package(url: "...", from: "4.0")`  |
| `*.tf`                                             | Terraform      | `source = "hashicorp/aws"`           |
| `Brewfile`                                         | Homebrew       | `brew "git"`                         |
| `conanfile.*`                                      | Conan (C/C++)  | `boost/1.83.0`                       |
| `flake.nix`                                        | Nix            | `github:owner/repo`                  |
| `.github/workflows/*.yml`                          | GitHub Actions | `uses: owner/repo@ref`               |

## API request behavior

The hook sends unique PURLs in bounded batches: up to 100 npm packages to the
malware-check endpoint and up to 1024 other packages to the PURL batch endpoint.
It does not cache verdicts. Duplicate packages within one edit are collapsed
before sending.

## Inconclusive results

Either API may return an inconclusive result. The hook records that as unknown,
never clean, and does not infer that a package is missing from an inconclusive
malware result.

## Audit log

Every invocation appends one JSONL record per checked dependency to
`~/.claude/audit/check-new-deps.jsonl`. Each record has:

- `ts` - timestamp (ms)
- `repo` - basename of `process.cwd()`
- `type` - ecosystem (`npm`, `pypi`, `cargo`, …)
- `name` - package name
- `namespace?` - scope/group when present
- `version?` - version range when present in the manifest
- `verdict` - one of `allow` / `block` / `unknown`
- `reason?` - block reason (only set when `verdict === 'block'`)
- `session?` - Claude session id (derived from `transcript_path`)

The log is **LOCAL ONLY**. Nothing in this file leaves the
developer's machine via this hook - no outbound channel is added.
Package names sent to the public API are limited to npm PURLs; the audit log
records checked dependencies locally.

## Wiring

The hook is registered in `.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Edit|Write",
        "hooks": [
          {
            "type": "command",
            "command": "node .claude/hooks/vowen/check-new-deps/index.mts"
          }
        ]
      }
    ]
  }
}
```

## Dependencies

All dependencies use `catalog:` references from the workspace root
(`pnpm-workspace.yaml`):

- No runtime or SDK dependency is required for malware checks.

## Exit codes

| Code | Meaning | What Claude does next                                              |
| ---- | ------- | ------------------------------------------------------------------ |
| `0`  | Allow   | Edit/Write proceeds normally.                                      |
| `2`  | Block   | Edit/Write is rejected; Claude reads the block reason from stderr. |

## Cross-vowen sync

This README and the hook itself live in
[`vowen`](https://github.com/vowenpkg/vowen/tree/main/packages/ai/catalog/hooks/vowen/check-new-deps)
and are required to be byte-identical across every vowen repo.
`scripts/sync-scaffolding.mts` flags drift; `--fix` rewrites it.

## Files

- `index.mts` - main hook (dependency extraction + malware verdict handling)
- `malware-api.mts` - bounded PURL API client and response validation
- `audit.mts` - local audit log
- `types.mts` - shared type definitions
- `package.json` / `tsconfig.json` - workspace and TS config
- `test/malware-api.test.mts` - PURL API request and response tests
