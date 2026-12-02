# test-dir-name-guard

**Type:** PreToolUse hook (GUARD - blocks).

## What it does

Blocks the creation of a test directory under any name but `test/`. Four
spellings are refused:

- `tests` - the plural drift, the common one
- `__tests__` - the jest layout
- `spec` / `specs` - the rspec layout

Two surfaces, one rule. An Edit / Write / MultiEdit whose `file_path` carries a
blocked segment creates the directory as a side effect, and a Bash `mkdir` names
it outright. Both are caught before the directory exists, because the cost of a
second spelling is paid later: a repo carrying both `test/` and `tests/` needs
two vitest configs, and every vowen script that walks tests has to learn the
fork.

A path inside `node_modules/` or `upstream/` is another project's layout and
passes.

## Bypass

Bypass slug: `test-dir-name`. The grant phrase is typed by the operator; an agent relaying it never counts as a grant.
