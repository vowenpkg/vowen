# @vowen/opencode-security-plugin

OpenCode security scanner plugin backed by `@vowen/security-scanner-core`.
It inspects `bash` and `shell` tool commands before execution and blocks
pinned npm package installs with fatal malware or verification advisories.

## Supported package managers

`npm`, `pnpm`, `yarn`, `bun`, `vlt`, `aube`, and `zpm` commands using `install`,
`i`, or `add` with explicit semantic versions such as `pkg@1.2.3` or
`@scope/pkg@1.2.3`.

## Usage

```js
export { VowenSecurityPlugin } from '@vowen/opencode-security-plugin'
```
