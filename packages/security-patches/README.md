# @vowen/security-patches

<picture><img src="https://raw.githubusercontent.com/vowenpkg/vowen/HEAD/assets/badges/security-patches.svg?v=4b7ce6d0e5bf" height="20" alt="Coverage" /></picture>

Share static pnpm patch rules across Vowen repos. No scripts run on install.

## Install

Pin the package, its hash, and static `include` keys in `pnpm-workspace.yaml`.

```yaml
configDependencies:
  '@vowen/security-patches': 0.1.0+sha512-<digest>
include:
  '@vowen/security-patches':
    - patchedDependencies
```

## Usage

Run `pnpm install` with pnpm 12.30.1 or newer. pnpm reads `patches/config.yaml`
from this pack and applies patches only to matching packages in your tree.
Unused patches are ignored by default.

Backport patches declare `fixes` with GitHub Security Advisory IDs so
`pnpm audit` suppresses resolved alerts.

## License

MIT
