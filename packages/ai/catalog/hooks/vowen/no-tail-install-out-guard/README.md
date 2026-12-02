# no-tail-install-out-guard

PreToolUse Bash hook that blocks install, test, check, build, and CI commands piped into `tail` or `head`.

These filters can hide test failures and report their own successful exit status while the command being tested failed. Let the full output print, or capture it to a log and preserve the original command's status before inspecting the log.

## Why

`pnpm i 2>&1 | tail -5` can hide warnings such as `[ERR_PNPM_IGNORED_BUILDS]`, peer-dependency mismatches, and soak-policy messages. A short `tail`/`head` window also makes it harder to see why an install failed.

Locally, the install passes because `node_modules/` was already built from a prior run, so pnpm skips the build-script approval gate. On a fresh CI runner with no cached `node_modules/`, the gate fires and the build fails.

This was a real shipping bug: v6.0.4 of the shared library shipped with `[ERR_PNPM_IGNORED_BUILDS] esbuild@0.27.7` on the fresh CI runner. The warning was in the local `pnpm i` output but above the `tail -5` window. The tag pointed at a known-red SHA.

## What it blocks

Pipes where the LHS is one of these protected commands and the RHS starts with `tail` / `head`:

| LHS                                                                                                                             | RHS                 |
| ------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `pnpm i` / `pnpm install` / `pnpm add` / `pnpm update` / `pnpm up`                                                              | `tail …` / `head …` |
| `pnpm test` / `pnpm check` / `pnpm ci`                                                                                          | `tail …` / `head …` |
| `pnpm exec …`                                                                                                                   | `tail …` / `head …` |
| `pnpm run check` / `run fix` / `run update` / `run install` / `run test` / `run cover` / `run build` / `run ci` / `run release` | `tail …` / `head …` |
| Same set under `npm` and `yarn`                                                                                                 | same                |

Leading `NAME=value` env assignments (`CI=true pnpm i`) don't disguise the match.

## What it does NOT block

- `pnpm i | grep -i warning` - grep scans the full output, exactly the recommended replacement.
- `pnpm i && echo done | tail -5` - the tail consumes `echo`, not pnpm. The `&&` separates independent commands.
- `git log | tail -20`, `ls | head -10`, `find … | head -1` - not protected test/check/build output.
- `pnpm test | tee log.txt` - tee passes through; no truncation, though a direct log redirect is clearer.

## How

The hook tokenizes the Bash command with `shell-quote`, splits on command separators (`|`, `&&`, `||`, `;`, `&`, newline), and looks for a `|` whose preceding segment is a protected command and whose following segment starts with `tail`/`head`. The pipe operator is the only one that fires; `&&`/`;` mean independent commands.

Fails open on malformed payloads or parse errors (exit 0).

## Bypass

None. The replacement is always available - `grep -iE "warning|error|ignored|fail"` (or any scan over the full output) gives the same context savings without hiding errors above the footer.

## Test

```sh
pnpm test
```
