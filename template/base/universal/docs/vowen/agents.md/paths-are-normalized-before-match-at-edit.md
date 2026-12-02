# Normalize path before match

A path-like variable must be normalized via `normalizePath()` (from
`.vowen/scripts/paths/normalize.mts`) or `toUnixPath()` before any
separator-sensitive operation is applied to it. Operating on an un-normalized
path with `/` literals or dual-separator regexes produces different results
across darwin/linux (`/`) and win32 (`\`) and is a latent cross-platform bug.

## The rule

Prove normalization in scope before:

- **Regex match/exec/test/replace on a path variable** - `re.test(filePath)` where
  `filePath` isn't already assigned from `normalizePath()` or `toUnixPath()`.
- **String separator ops** - `.split('/')`, `.startsWith('/')`, `.endsWith('/')`,
  `.includes('/')` on a path-like variable.

"Proven normalized" means an assignment creates the variable from
`normalizePath()` or `toUnixPath()`, or a call normalizes that variable within
the preceding 20 lines.

## Enforcement surfaces

| Surface                  | File                                                                   | What it catches                                              |
| ------------------------ | ---------------------------------------------------------------------- | ------------------------------------------------------------ |
| Lint rule (write-time)   | `vowen/paths-are-normalized-before-match-at-edit`                      | Un-normalized path ops in any edited `.ts`/`.mts` source     |
| Belt check (commit-time) | `.vowen/scripts/check/paths-are-normalized-before-match-at-commit.mts` | Backlog scan of all committed source files                   |
| Stop hook (save-time)    | `.claude/hooks/vowen/path-regex-normalize-nudge/`                      | Dual-separator regex writes (overlapping surface; keep both) |

The lint rule auto-fixes by wrapping the path argument in `normalizePath(…)`.
The check script is text-based (no full AST); a small false-positive rate is
acceptable because the lint rule is the authoritative gate.

## Shared git helper

`.vowen/scripts/git/porcelain.mts` exports `gitPorcelain(cwd)` and
`parsePorcelain(raw)`. `parsePorcelain` uses `stdioString: false` to avoid
the default trim, which strips the leading-space status char from `M
path` entries and corrupts the status column. New callers that need untrimmed
porcelain should import from this shared module; `land.mts` has its own
inlined copy (predates the module) and is NOT migrated here to avoid touching
the hook-owned file.

## Path-like heuristics

A variable is considered path-like when its name matches:

```text
(?:^|_)(?:path|file|dir|cwd|root|src|dest|target|from|to|base|entry|output|input|abs|rel)(?:_|$)
| Path$ | File$ | Dir$
```

Any identifier becomes path-like when its binding carries path provenance. An
assignment from a Node path API or `fileURLToPath()` proves the result. Passing
the binding to one of those APIs also proves the subject, regardless of whether
that proof appears before or after a separator operation. Reassignment starts a
new provenance generation and clears prior path and normalization facts.
Shadowed bindings remain independent. Scalar and callback uses stay outside the
rule without path evidence in their binding generation.
