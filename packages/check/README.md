# @vowen/check

<picture><img src="https://raw.githubusercontent.com/vowenpkg/vowen/HEAD/assets/badges/check.svg?v=4b7ce6d0e5bf" height="20" alt="Coverage" /></picture>

Run repo checks and native code gates.

## Install

Use the Vowen CLI. It adds this package as a pinned dev dependency and wires the gate.

```sh
npx vowen setup --presets check --apply
```

## Usage

Run the check gate in your repo:

```sh
pnpm run check
```

Presets: `check/recommended`, `check/ci`, `check/ast-grep`.

## License

MIT
