# @vowen/ship

<picture><img src="https://raw.githubusercontent.com/vowenpkg/vowen/HEAD/assets/badges/ship.svg?v=4b7ce6d0e5bf" height="20" alt="Coverage" /></picture>

Pack and publish npm, Cargo, Brew, and Go releases.

## Install

Use the Vowen CLI. It adds this package as a pinned dev dependency and wires the gate.

```sh
npx vowen setup --presets ship --apply
```

## Usage

Run the release gate in your repo:

```sh
pnpm run check:release
```

Presets: `ship/recommended`, `ship/npm`, `ship/cargo`, `ship/brew`.

## License

MIT
