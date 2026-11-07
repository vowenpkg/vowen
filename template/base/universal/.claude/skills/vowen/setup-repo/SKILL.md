---
name: setup-repo
description: 'Repo onboarding wizard: tokens, keychain, shell bridge, tools, hooks, initialization.'
user-invocable: true
allowed-tools: Read, Bash, Edit, Write
model: claude-sonnet-5
context: fork
metadata:
  internal: true
---

# setup-repo

Master onboarding wizard. Runs each setup phase in order, skips phases already complete, and surfaces a clear summary at the end.

Before any browser setup step, identify the controlled profile and actual launch
mode. Before requesting attended input, verify the exact headed window and
prompt are visible using the [attended browser preflight](../../../../docs/vowen/workflows/chrome-mcp-sessions.md#attended-browser-preflight).
Never infer visibility from an automation snapshot or from activating Chrome.

## When to Use

- First time cloning a keel repo on a new machine
- Onboarding a new engineer to any socket-\* repo
- After a machine rebuild or credential rotation
- When `/setup-security-tools` reports missing tools or a bad token

## Sub-setups (each runnable standalone via scripts)

| Script                                        | What it does                                                                   |
| --------------------------------------------- | ------------------------------------------------------------------------------ |
| `node scripts/vowen/setup/token.mts`          | API token → OS keychain + shell rc bridge                                      |
| `node scripts/vowen/setup/claude/run.mts`     | Harden `~/.claude.json` (`copyOnSelect: false`)                                |
| `node scripts/vowen/install-sfw.mts`          | Keel Firewall shims                                                          |
| `pnpm run ai:drive:setup`                     | Build and install the current-user browser bridge                              |
| `/setup-security-tools` (agentshield, zizmor) | Security scanners - installed by the SessionStart hook, not standalone scripts |

`/setup-repo` runs all scripts in the order below and produces a summary.

## Phases

Run each phase in order. Skip any phase whose check reports "already done." After all phases, print a summary table.

---

### Phase 0 - Preflight

```bash
node --version          # must be >= 22.6
pnpm --version          # must be present
git config user.email   # must be set
```

If Node < 22.6: stop and tell the engineer to upgrade (nvm / fnm recommended). The native host and type-stripping require Node 22.6+.

---

### Local account selection

Use `pnpm run setup:credentials --list` for managed credential definitions.
Run setup in a terminal. Select ownership scope, provider account, and workspace explicitly.
Do not infer provider accounts from the OS username or hardcode employee identities.
Use `pnpm run setup:github:app --role pr|release` for atomic App credential pairs.
Use `pnpm run doctor:credentials --json` to inspect metadata without reading secret values.
Resume interrupted imports with the operation ID and `credentials:migrate --apply`.
Source credentials remain unchanged. Vendor clients keep their own storage contracts.
Follow [token hygiene](../../../../docs/vowen/agents.md/token-hygiene.md) for namespace and broker rules.

### Phase 1 - API Token

Check for an existing token:

```bash
node scripts/vowen/setup/security/tools.mts --check-token
```

If missing or `--rotate` was passed, run the interactive install to prompt and persist to the OS keychain:

```bash
node scripts/vowen/setup/security/tools.mts
```

This writes `KEEL_API_TOKEN` **and** `KEEL_API_KEY` to the OS keychain:

- macOS: Keychain Access (`security add-generic-password`, service `keel-cli`)
- Linux: `secret-tool store`, service `keel-cli`
- Windows: PowerShell CredentialManager → DPAPI file fallback

Skip if the token is already present and `--rotate` was not passed.

---

### Phase 2 - Shell RC Bridge

Ensures `KEEL_API_KEY` is exported in the user's shell so every terminal session has it without a keychain read.

Runs automatically as part of Phase 1 (`wireBridgeIntoShellRc` in `operator-prompts.mts`). Verify it landed:

```bash
grep -l "KEEL_API_KEY" ~/.zshrc ~/.bashrc ~/.bash_profile ~/.config/fish/config.fish 2>/dev/null | head -1
```

If missing (CI machine, fish shell, non-standard rc): tell the engineer to add:

```sh
export KEEL_API_KEY="$(security find-generic-password -s keel-cli -a KEEL_API_KEY -w 2>/dev/null)"
```

---

### Phase 3 - Native Messaging Host

Installs the Chrome native messaging host manifest so the Trusted Publisher extension can read the token from the keychain without requiring `KEEL_API_TOKEN` in the browser environment.

```bash
node -e "import('@fleet/lib-stable/native-messaging/install').then(m => {
  const r = m.installNativeHost({ allowedOrigins: ['*'] })
  console.log('installed:', r.manifestPaths.join(', '))
})"
```

Manifest lands at:

- macOS: `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/dev.vowen.trusted_publisher_host.json`
- Linux: `~/.config/google-chrome/NativeMessagingHosts/dev.vowen.trusted_publisher_host.json`
- Windows: `%APPDATA%\Google\Chrome\User Data\NativeMessagingHosts\` + HKCU registry key

Skip if the manifest file already exists and the token hasn't rotated.

Build the Keel extension and current-user native host:

```bash
pnpm run ai:drive:setup --json
```

The command reports the unpacked extension directory. Open
`chrome://extensions`, enable Developer mode, and select **Load unpacked**.
Select the reported directory.

Verify the loaded extension and native host:

```bash
pnpm run ai:drive:verify
pnpm run ai:drive:doctor
```

`ai:drive:setup` stops when Chrome policy blocks Developer mode or user-level
native messaging. Ask the device administrator to change the effective policy.
The setup command does not modify Chrome policy.

`prepare` checks the installation. It reports the setup command when the
installation is missing or stale.

---

### Phase 4 - Security Tools

Runs the full security toolchain installer:

```bash
node scripts/vowen/setup/security/tools.mts
```

Installs: AgentShield, Zizmor, SFW (Keel Firewall), TruffleHog, Trivy, OpenGrep, uv, Janus, cdxgen, synp. Each is skipped if already current.

After install, add the SFW shim directory to PATH if not already present:

```bash
export PATH="$HOME/.vowen/_keel/shims:$PATH"
```

---

### Phase 5 - Repo Initialization

```bash
pnpm install            # install deps
pnpm run check --all    # verify the repo is green
```

If `pnpm run check` fails, surface the failures and stop - the repo needs fixing before it's usable.

---

## Summary Table

After all phases complete, print:

```
Phase                   Status
─────────────────────── ──────────────────────────────
Preflight               ✓ Node 22.14 / pnpm 10.x
API Token               ✓ found via keychain (KEEL_API_TOKEN)
Shell RC Bridge         ✓ ~/.zshrc
Native Messaging Host   ✓ ~/Library/...NativeMessagingHosts/...json
Security Tools          ✓ AgentShield · Zizmor · SFW · 7 more
Repo Init               ✓ pnpm install + check passed
```

---

## Options

Pass these in chat when invoking:

| Option               | Effect                                                             |
| -------------------- | ------------------------------------------------------------------ |
| `--rotate`           | Re-prompt for the API token even if one exists                     |
| `--skip-tools`       | Skip Phase 4 (security tools) - useful on CI/headless              |
| `--skip-native-host` | Skip Phase 3 (native messaging host) - non-browser environments    |
| `--check`            | Check-only mode: report what's missing without installing anything |

---

## CLI-first authentication

- Try the supported app CLI before `ai:drive` for authentication, publishing, and release operations.
- If the CLI requests browser consent, complete it through the CLI's owned `ai:drive` task.
- Use browser auth as a fallback only when no CLI supports the action or the CLI cannot start.
- Stop on CLI authentication or validation errors. Do not reroute them through the browser.
- `crates:auth` creates a new crates.io token in the attended account page. `cargo login` stores an existing token; it cannot issue one.
- `github:browser` performs signed-in page work in its owned browser task.

## MCP browser authentication

- Follow [Chrome MCP sessions](../../../../docs/vowen/workflows/chrome-mcp-sessions.md) before starting or renewing authentication. Validate saved sessions through a read-only request or service page.
- For a provider in `scripts/vowen/mcp/providers.mts`, run `pnpm mcp <keel-server>` from the intended client session. The command detects the active client, requests ai:drive consent, verifies the connection, removes its task browser, and keeps credentials in the native client store.
- For Slack, run `pnpm mcp slack login` for attended sign-in through Sigil, followed by native OAuth. Run `pnpm mcp slack logout` to clear the selected client's hosted credential. Use `pnpm mcp slack --refresh` only after a Slack tool reports an authentication error.
- CI checks Slack connection status without opening a browser. CI rejects `--refresh` before configuration or native commands.
- A successful Slack setup identifies `feet-slack` and its native client. It does not provision local `keel-slack` credentials or repair another client's closed transport. Verify a read-only tool in the authenticated client before claiming access.
- Reuse valid credentials. Authenticate after missing or expired credentials, including after server renames; do not force login on each launch.
- Never request credentials in chat or read stored credential values to verify login. Report cancelled or failed browser authorization accurately.

## Orchestration Notes

- Phases 1–4 call into `setup-security-tools/install.mts` which already handles idempotency - re-running is safe.
- Phase 3 (`installNativeHost`) is in `@fleet/lib-stable/native-messaging/install`. If that module isn't built yet (pre-6.0.8), skip gracefully.
- Never prompt interactively in CI (`getCI()` returns true). In CI, skip Phases 1–3 silently and report "CI environment - keychain setup skipped."
- Phase 5 (`pnpm install + check`) is the only phase that can fail the wizard hard. All other failures are surfaced as warnings with recovery hints.
