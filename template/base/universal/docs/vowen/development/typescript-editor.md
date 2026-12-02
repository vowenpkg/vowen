# TypeScript editor setup

`tsrs` is an optional Rust implementation of the TypeScript 7 compiler and language server. Vowen pins it for the type parity lane. Install it in a member only when you want to use it in an editor.

## Install `tsrs`

Run this command from the member repository root:

```sh
pnpm add -D tsrs@catalog:
```

This uses the Vowen catalog pin. The current package is a development build. Check the upstream [compatibility notes](https://github.com/oxc-project/tsrs/blob/main/docs/COMPATIBILITY.md) before you rely on it for a project.

The current Vowen native package set supports macOS x64/arm64, Windows x64, and Linux x64/arm64 with glibc or musl.

## VS Code and Cursor

The TypeScript 7 native preview extension looks for an executable named `tsgo` or `tsc` inside the directory set by `js/ts.tsdk.path`. Point that directory at a small shim containing the installed `tsrs` executable:

```sh
mkdir -p "$HOME/.tsrs-tsdk"
ln -sfn "$PWD/node_modules/tsrs/bin/tsrs" "$HOME/.tsrs-tsdk/tsgo"
```

Set `js/ts.tsdk.path` in your editor's user settings to the absolute path of `$HOME/.tsrs-tsdk`. Restart the TypeScript server after you change the setting. The TypeScript extension may ask you to trust the workspace SDK.

The setting takes a directory, not the `tsrs` executable path. See the upstream [`tsrs` editor instructions](https://github.com/oxc-project/tsrs/blob/main/docs/LSP.md#editor-setup) for the current extension behavior.

## Zed

Set the `typescript-ls` binary path to the installed `tsrs` executable in your Zed settings:

```json
{
  "lsp": {
    "typescript-ls": {
      "binary": {
        "path": "node_modules/tsrs/bin/tsrs",
        "arguments": ["--lsp", "-stdio"]
      }
    }
  }
}
```

Use Zed's language-server selection settings to select `typescript-ls` for TypeScript, TSX, JavaScript, and JSX files. Disable another TypeScript server for those files to prevent duplicate diagnostics.
