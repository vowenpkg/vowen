# @vowen/opencode-security-plugin

<picture><img src="https://raw.githubusercontent.com/vowenpkg/vowen/HEAD/assets/badges/opencode-security-plugin.svg?v=4b7ce6d0e5bf" height="20" alt="Coverage" /></picture>

Block malware installs in OpenCode shell commands.

## Install

```sh
opencode plugin add @vowen/opencode-security-plugin
```

## Usage

Add the plugin to `opencode.json`. OpenCode installs and loads it on startup.

```json
{
  "plugin": ["@vowen/opencode-security-plugin"]
}
```

## License

MIT
