# Structural search and codemods with ast-grep

Use `ast-grep` to search, lint, and rewrite code by syntax tree instead of plain text.
Vowen pins `ast-grep` with verified SHA-512 hashes in `.vowen/scripts/setup/external-tools.json`.

## Install the pinned binary

Run the setup script from the repository root:

```sh
node .vowen/scripts/setup/ast-grep.mts
```

You also get `ast-grep` when you run the full tool bootstrap with `node .vowen/scripts/setup/tools.mts`.
The installer checks the archive hash and places the binary in the Vowen rack.
It writes `ast-grep` and `sg` shims in `~/.vowen/_vowen/bin`.
Both shims run the racked `ast-grep` binary directly.

## Project layout

Vowen stores the root config in `sgconfig.yml` and puts rules under `.config/ast-grep/`:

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

Run a one-off structural search from the command line:

```sh
ast-grep run --lang ts --pattern 'eval($$$ARGS)' src
```

## Vowen presets and checks

Vowen exposes `ast-grep` through three surfaces:

- `lint/ast-grep` in `@vowen/lint` provides the `sgconfig.yml` and starter rule preset.
- `check/ast-grep` in `@vowen/check` validates `sgconfig.yml`, rules, utilities, and rule tests.
- `settings/ast-grep` in the Vowen catalog copies the starter config, rules, utilities, and tests into a repository.

Run the static config check directly without executing `ast-grep`:

```sh
node .vowen/scripts/check/ast-grep-config-is-valid.mts
```

You can also run the Code-is-Law check directly:

```sh
node packages/check/codify/check-ast-grep-config.mts
```

See the [ast-grep guide](https://ast-grep.github.io/) for full pattern and rule syntax.
