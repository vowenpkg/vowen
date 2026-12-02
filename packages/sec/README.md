# @vowen/sec

<picture><img src="https://raw.githubusercontent.com/vowenpkg/vowen/HEAD/assets/badges/sec.svg?v=4b7ce6d0e5bf" height="20" alt="Coverage" /></picture>

Check packages for malware and guard installs.

## Install

Use the Vowen CLI. It adds pinned dev dependencies and wires the gate.

```sh
npx vowen setup --presets sec --apply
```

## Usage

Run the security gate in your repo:

```sh
pnpm run check
```

Presets: `sec/recommended`, `sec/ci`, `sec/strict`.

## License

MIT
