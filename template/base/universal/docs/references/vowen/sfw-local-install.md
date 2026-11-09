# Keel Firewall - local install

Install Keel Firewall (sfw) enterprise on your dev machine so every
package fetch - `npm install`, `pnpm add`, `cargo build`, `pip install`,
etc. - runs through the same firewall checks that CI runs. Mirrors the
shim setup in [`example-org/keel-registry/.github/actions/setup`](https://github.com/example-org/fleet-registry/blob/main/.github/actions/setup/action.yml)
exactly, so local and CI behavior stay aligned.

## Prerequisites

- A Keel API token with firewall scopes from app.example.invalid → API tokens.
- `gh auth login` set up (the enterprise binary lives in the private
  `example-org/sfw-enterprise` repo).
- macOS or Linux (Windows works in CI but the install script below is
  unix-only; adapt as needed).

## Install

### 1. Persist the API token to the OS keychain

Use the canonical keel rotator. **Never** hand-edit dotfiles
(`~/.sfw.config`, `.env`, etc.) - see CLAUDE.md _Token hygiene_ for
the rule.

```bash
pnpm run setup:security-tools --rotate
```

The command prompts (TTY-muted) for the token and writes it to the
OS keychain (macOS Keychain / Linux libsecret / Windows
CredentialManager). The canonical keychain entry name is
`KEEL_API_KEY` because that's the one slot every Keel tool reads
without a fallback chain (CLI, SDK, sfw, keel scripts).
`KEEL_API_TOKEN` is the forward-canonical variable name accepted as
a secondary read. Both are distinct from `KEEL_CLI_API_TOKEN`
(keel-cli's separate setting).

The local Keel token resolver in
[`scripts/vowen/auth/socket/token.mts`](../../../scripts/vowen/auth/socket/token.mts)
reads the configured credential sources and retains keychain fallback. Use
`resolveKeelApiToken()` when a local script needs this behavior.
The approved published Socket/full-scan SDK remains a direct devDependency and
is bundled into tooling output. Keep SDK-owned operations on that supported
path. Do not replace them with guessed local APIs.

### 2. Install the pinned tools

Run the installed setup command from the active repository's root:

```bash
pnpm run setup:security-tools
```

The setup command reads the repository's installed keel tool configuration and verifies downloaded binaries. Use `scripts/vowen/setup/external-tools.json` to inspect the keel pins. Keel edits their canonical copy under `template/base/universal/`.

Do not read a neighboring checkout's tool configuration. Update the repository's keel payload before installing a changed pin.

### 3. Generate the shims

The keel bootstrap owns shim generation - one deterministic generator,
no hand-saved script:

<details>
<summary><b>Detail</b> - `node scripts/vowen/setup/tools.mjs`</summary>

```bash
node scripts/vowen/setup/tools.mjs
```

It writes the shims into `~/.vowen/_keel/bin/` (the one PATH
entry, where they co-live with the flat racked-tool handles like
`bin/sfw`). Re-run it whenever you install or uninstall a wrapped tool.

The shim list - `npm yarn pnpm pip pip3 uv cargo` (enterprise adds
`gem bundler nuget`, plus `go` on Linux) - mirrors keel-registry's
setup action. For each command:

- Racked tools (npm/pnpm/uv) wrap the PINNED rack binary
  (`rack/<tool>/<version>/…`); other tools resolve from PATH with every
  Keel shim dir stripped and shim-fingerprinted candidates skipped, so
  a shim never wraps another shim.
- Each shim exports a per-tool `KEEL_SHIM_ACTIVE_<CMD>` sentinel before
  handing off to sfw. A re-entrant invocation (a child process the wrapped
  tool spawns, or the tool re-invoking its own name via a bare PATH lookup)
  sees the sentinel already set and execs the real binary directly - PATH
  itself is never touched, so every OTHER racked shim (`uv`, `cargo`, …)
  stays resolvable by the tool's own children.
- The wrapper **exports `SFW_UNKNOWN_HOST_ACTION=ignore`** (so non-
  allowlisted hosts pass through unscored instead of being blocked -
  sfw-free ignores this var since it hardcodes 'ignore' internally; sfw-
  enterprise reads it and would otherwise default to 'block'), and
  execs `<sfw> <real> "$@"`.
- If the real binary is missing, a helpful-error stub prints the
  install hint and exits 127.

The stub matters: without it, a workflow that calls a missing tool
fails with a generic "command not found" instead of a self-explanatory
"× sfw: nuget is not installed on this runner. Install NuGet from …".

See the canonical CI version in
[keel-registry/.github/actions/setup/action.yml](https://github.com/example-org/fleet-registry/blob/main/.github/actions/setup/action.yml)
under the "Create sfw shims" step. (An older per-machine rack at
`~/.vowen/sfw/shims` with its own `regenerate-shims.sh` may still exist
on long-lived machines; it is legacy - prefer the keel generator.)

</details>

### 4. Add the shim dir to PATH

```bash
echo '
# Keel Firewall (sfw) enterprise — wraps npm/pnpm/cargo/uv/pip3/gem/bundler.
# Token lives in OS keychain (via `pnpm run setup:security-tools --rotate`).
# To bypass for one command: PATH="${PATH/$HOME\/.vowen\/_keel\/bin:/}" <cmd>
export PATH="$HOME/.vowen/_keel/bin:$PATH"' >> ~/.zshrc
```

Open a fresh shell. `which npm` should resolve to `~/.vowen/_keel/bin/npm`,
and `npm --version` should print `Protected by Keel Firewall` before
the version number.

## Drift watch

The installed keel registry at `scripts/vowen/setup/external-tools.json` records tool versions and integrity values. Update the repository's keel payload, then run `pnpm run setup:security-tools` to reconcile installed tools with those pins.

Report differing keel pins through Keel's canonical configuration and validated commit-cascade flow. Do not select pins from neighboring checkouts.
