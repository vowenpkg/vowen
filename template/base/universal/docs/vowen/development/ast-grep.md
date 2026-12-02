# Structural search and codemods with ast-grep

Use `ast-grep` to search, lint, and rewrite code by syntax tree instead of plain text.
Vowen pins `ast-grep` with verified SHA-512 hashes in `.vowen/scripts/setup/external-tools.json`.

## Install the pinned binary

Run the setup script from the repository root:

```sh
node .vowen/scripts/setup/ast-grep.mts
```

You also get `ast-grep` when you run `node .vowen/scripts/setup/tools.mts`.
The installer checks the archive hash and places the binary in the Vowen rack.
It writes `ast-grep` and `sg` shims in `~/.vowen/_vowen/bin`.
Both shims run the racked `ast-grep` binary directly.

## Project layout

Keep `sgconfig.yml` at the repository root and store rules under `.config/ast-grep/`:

- `sgconfig.yml` lists your rule, utility, and test folders.
- `.config/ast-grep/rules/` holds structural lint and rewrite rules.
- `.config/ast-grep/utils/` holds shared matchers that rules reuse.
- `.config/ast-grep/rule-tests/` holds valid and invalid code cases for each rule.

## Run scans and rule tests

Run rule tests after you edit any rule or utility file:

```sh
ast-grep test --skip-snapshot-tests
```

Scan the repository with all configured rules:

```sh
ast-grep scan
```

Apply structural fixes from rules that define a `fix` rewrite:

```sh
ast-grep scan --update-all
```

## Validate the configuration

Run the Vowen config check to catch broken YAML, missing folders, duplicate rule IDs, or orphan tests:

```sh
node .vowen/scripts/check/ast-grep-config-is-valid.mts
```

See the [ast-grep guide](https://ast-grep.github.io/) for full pattern and rule syntax.
