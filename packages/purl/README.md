# @vowen/purl

<picture><img src="https://raw.githubusercontent.com/vowenpkg/vowen/HEAD/assets/badges/purl.svg?v=66258ab9f3b4" height="20" alt="Coverage" /></picture>

Parse, build, and match Package URLs and version ranges.

## Install

```sh
pnpm add @vowen/purl
```

## Usage

```ts
import { PackageURL } from '@vowen/purl'

const purl = PackageURL.fromString('pkg:npm/%40vowen/purl@0.1.0')
console.log(purl.name, purl.version)
```

## License

MIT
