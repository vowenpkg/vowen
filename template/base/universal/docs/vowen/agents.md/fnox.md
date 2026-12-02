# Fnox

[Fnox](https://fnox.jdx.dev/) supplies secrets to a command from configured
providers. Vowen pins and installs its upstream release through the security
tools installer; the installer verifies the release asset before use and the
normal release soak applies to version updates.

## Configure a local secret provider

Use the OS keychain for a small number of machine-local credentials. Keep the
provider reference in `fnox.toml`; never commit secret values:

```toml
[providers.vowen]
type = "keychain"
service = "vowen"

[secrets]
GH_TOKEN = { provider = "vowen", value = "github-token", env = "exec" }
```

Add a value through Fnox's hidden prompt:

```sh
fnox set GH_TOKEN --provider vowen --key-name github-token
```

To pass the secret only to a child command, use:

```sh
fnox exec -- <command> [args...]
```

Fnox resolves the provider when the command starts. The secret is not written
to the repository or placed in the command's arguments. macOS may show a
keychain access prompt. Fnox also supports per-read Touch ID when configured,
but that requires its separately signed `Fnox.app` helper; Vowen installs the
CLI and does not enable that option by default.

## Vowen setup

Install or repair the pinned tool with:

```sh
node .vowen/scripts/setup/security/tools.mts
```

The security tool pin lives in
`.vowen/scripts/setup/security/external-tools.json`. Update it through the
security tools update workflow so the release date, checksums, and soak policy
stay together.
