# @vowen/bun-security-scanner

<picture><img src="https://raw.githubusercontent.com/vowenpkg/vowen/HEAD/assets/badges/bun-security-scanner.svg?v=4b7ce6d0e5bf" height="20" alt="Coverage" /></picture>

Scan npm installs for malware in Bun.

## Install

```sh
bun add -D @vowen/bun-security-scanner
```

## Usage

Requires Bun 1.4.4 or newer. Add this to `bunfig.toml`:

```toml
[install.security]
scanner = "@vowen/bun-security-scanner"
```

## License

MIT
