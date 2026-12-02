# @vowen/lint

<picture><img src="https://raw.githubusercontent.com/vowenpkg/vowen/HEAD/assets/badges/lint.svg?v=4b7ce6d0e5bf" height="20" alt="Coverage" /></picture>

Lint code with Oxlint, Clippy, and Markdown rules.

## Install

Use the Vowen CLI. It adds this package as a pinned dev dependency and wires the gate.

```sh
npx vowen setup --presets lint --apply
```

## Usage

Run the lint gate in your repo:

```sh
pnpm run lint
```

Presets: `lint/recommended`, `lint/strict`, `lint/ast-grep`.

## License

MIT
