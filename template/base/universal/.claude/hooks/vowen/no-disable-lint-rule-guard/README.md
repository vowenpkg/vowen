# no-disable-lint-rule-guard

PreToolUse hook that blocks Edit/Write operations adding `"some-rule": "off"` or `"warn"` to an oxlint or `.eslintrc` config file. It permits a warning-only rule to change from `warn` to `off`.

## Why

Lint rules catch bugs and style drift. Warning-level rules still run without blocking delivery. Set advisory warning-only rules to `off`. Keep blocking rules at `error` and fix their findings.

## What it catches

Block examples:

- Adding `"keel/example-foo-rule": "off"` to `.config/vowen/oxlintrc.json`
- Adding `"no-console": "warn"` to `.eslintrc.json`
- Writing a new lint config file that already contains rule disables

Allow examples:

- Editing a lint config to add new rules
- Changing a warning-only rule from `warn` to `off`
- Editing a lint config to REMOVE a rule disable (i.e. re-enabling)
- Edits to any non-config file
- Per-line `oxlint-disable-next-line <rule> -- <reason>` comments: those live in source files, not config

## How to bypass

`Allow disable-lint-rule bypass` typed verbatim in a recent message. Use sparingly - the right answer is almost always to fix the code or use a per-line exemption with a reason.

## Test

```sh
pnpm test
```
