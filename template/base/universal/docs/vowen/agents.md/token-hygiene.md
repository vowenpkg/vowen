# Token hygiene

The CLAUDE.md `### Token hygiene` section is the headline rule plus the canonical env-var name. This file is the full spec and the surrounding placeholder / cross-repo-path conventions.

## Headline

Never emit the raw value of any secret to tool output, commits, comments, or replies. The `.claude/hooks/vowen/token-guard/` `PreToolUse` hook blocks the deterministic patterns (literal token shapes, env dumps, `.env*` reads, unfiltered `curl -H "Authorization:"`, sensitive-name commands without redaction). When the hook blocks a command, rewrite. Don't bypass.

A Write/Edit whose content carries a secret VALUE shape (`AKIA…`, `ghp_…`, `sktsec_…`, a JWT, a PEM key) is blocked at edit time - the twin of the commit-time scan (`.claude/hooks/vowen/secret-content-guard/`; bypass `Allow secret-content bypass`).

Behavior the hook can't catch: redact `token` / `jwt` / `access_token` / `refresh_token` / `api_key` / `secret` / `password` / `authorization` fields when citing API responses. Show key _names_ only when displaying `.env.local`. If a user pastes a secret, treat it as compromised and ask them to rotate.

Full hook spec in [`.claude/hooks/vowen/token-guard/README.md`](../../../.claude/hooks/vowen/token-guard/README.md).

## Agent vault access

The global `no-vault-read-guard` rejects the CUA JavaScript evaluator and direct
`op` CLI calls before execution. It has no bypass. CUA reset remains available.
This also rejects browser-only CUA code: persistent app and tab references make
source-text filters insufficient to identify a vault read.

Use reviewed keel credential helpers for protected injection and metadata.
Do not inspect vault screens, secret-note previews, or raw item responses.
Shell capture and a downstream filter do not authorize a direct vault read.
The guard covers these tool routes; it does not isolate arbitrary programs at
the OS level or redact tool results after a read.

## Where tokens live

Tokens belong in env vars (CI) or the OS keychain (dev local). Nowhere else. Never in `.env` / `.env.local` / `.envrc` / `~/.sfw.config` / `~/.config/vowen/*` / any dotfile. Dotfiles leak via accidental commits, file-indexers, backup clients, shell-history dumps. Enforced by `.claude/hooks/vowen/no-token-in-dotenv-guard/`.

`gh` keeps its native GitHub credential. Run `pnpm gh status` to check
the active account, required scopes, and a live read-only organization request.
The check does not copy the token into Sockeye or print it. Keychain storage is
preferred. The status report names the source so you can migrate a plaintext
`hosts-file` login through the attended setup when needed.

The keel-pack publisher first uses its managed GitHub credential. When that
credential is not configured, it can read the active token from `gh auth token`
for the duration of the release operation. The token stays in process memory
and the operation's temporary environment; the script never prints or stores
it. The GitHub API verifies the requested repository and release CI before any
producer runs.

## Local Keychain prompts

Use `scripts/vowen/auth/keychain/store.mts` for local credential reads,
writes, and deletion. On macOS, concurrent reads of the same address share their pending
result across processes. Different operations wait; writes keep their order.
Keep the current prompt open until you answer it. Do not retry a waiting request.

If the login Keychain is confirmed locked, run
`pnpm gh login --unlock-keychain` once. Enter the Keychain password
only in the macOS dialog. This attended flow reuses the existing GitHub login,
verifies native storage, and captures the credential into the keel slot.
Concurrent matching requests share the operation. Cancellation stops recovery;
do not rerun it automatically. Status checks and background commands never unlock.

A failed item read or write does not establish that the Keychain is locked.
Preserve the native exit status and check item access before choosing recovery.
An unlocked Keychain can still reject an item operation. Do not reset the
Keychain, broaden permissions, or delete credentials to clear that error.

Cancellation or an uncertain failure stops the queued requests. A new attended
request may retry after the current request ends. Never restart a pending
request because a short timer elapsed. Credential values travel only through
memory and the private local socket; coordination files contain no secrets.

Native credential import and biometric writers use the same prompt boundary.
`scripts/vowen/check/keychain-reads-are-test-safe.mts` rejects raw storage
imports outside the shared adapter. Tests inject fake storage and never unlock
the real Keychain.

1Password callers use `credentials/one-password/request.mts`. Matching reads
share one pending result. Account, command, result type, and authentication
configuration identify the request. Secrets are not cached after completion.
On macOS, sharing spans processes; other platforms coordinate within each
process. A failed request stops the requests already waiting behind it.

npm login shares credential recovery, browser authentication, and token storage
through `npm/auth/pending.mts`. Its separate coordinator avoids holding the
Keychain queue while a browser task waits. Sharing spans processes on macOS and
Linux, and stays within one process on Windows. Publish, trust, and stage
approvals retain separate grants. If a bridge action fails after the correct
login tab opens, keep that tab and the CLI polling alive.

GitHub login checks authentication and required scopes separately from storage.
`pnpm gh status` verifies access with the scopes already granted and reports the
native source. To move a plaintext `hosts-file` login into Keychain storage,
run the attended `pnpm gh login --unlock-keychain` flow once. A failed Keychain
operation does not invalidate a working GitHub login and does not start another
browser flow.

If a caller dies during a native operation, the coordinator retains its active
record and rejects new operations. Process death does not prove that the dialog
closed. To recover, close the pending dialog and stop the affected credential
commands. Then remove `coordinator.sock`, `coordinator.json`, and
`coordinator.lock` from the private directory returned by
`credentialKeychainPromptIpcDirectory()` and rerun the attended command.
Never remove these files while a credential command is active.

**Why:** independent credential helpers can stack unlock dialogs and retry a
cancelled request before you can respond.

## CI secret inventory

[`scripts/vowen/github/ci/secrets.json`](../../../scripts/vowen/github/ci/secrets.json)
records allowed credential names and purposes for repository and organization secrets.
[`scripts/vowen/github/ci/variables.json`](../../../scripts/vowen/github/ci/variables.json)
records approved public Actions variable names and values.
Catalog names are optional at repository scope. The inventory check requires only the repository-specific names in `SECRET_EXPECTATIONS`.
It rejects unknown or retired secret names and undeclared Actions variables.
Store credential values in 1Password. Use the approved setup flow to provision credentials without printing their values.

App client IDs prefer secrets and allow matching organization variables during migration.
Workflow expressions use `secrets.KEEL_PR_CLIENT_ID || vars.KEEL_PR_CLIENT_ID` and the corresponding Release App names.
Local CI passes a supplied client ID through the environment before an explicit `--var` fallback.
Without a supplied local value, Sockeye resolves the named credential through its configured credential store.
An absent variable fallback does not block a secret source.
Private keys and API tokens remain secret-only.
Do not embed credential values in source files.
`scripts/vowen/check/workflows-have-no-retired-secrets.mts` rejects incorrect credential contexts, credential defaults, and embedded App identifiers.
The secret catalog contains names and purposes only. The public variable catalog contains approved values.
Neither catalog verifies remote availability.

Repository secret listings omit inherited organization secrets.
Verify organization access separately when a workflow relies on inherited credentials.
A repository secret overrides an organization secret with the same name.
GitHub supplies `GITHUB_TOKEN` per job under the workflow's configured permissions.

## Organization GitHub App

The PR App and Release App are enterprise-managed. Their organization
installations give them access to all `example-org` repositories. Do not create,
replace, or repair either installation in one repository.

The Release App manages Actions runs and release content. Its release profile
requests Contents write and Actions write. Its keel payload profile requests
Contents read only. Protected npm ledger operations use a dedicated profile:
Administration read plus Contents write for publication, and Administration
read plus Contents read for scan-only fallback. Keep the Actions API token
separate from the ledger token.

Release ledger setup uses your administrator access to verify an empty ruleset
bypass list. Runtime ledger access uses the dedicated Administration-read
profile and verifies the visible append-only rules. GitHub may omit the bypass list from
read-only ruleset responses; omission is not an empty list. Reject any visible
nonempty or malformed list. Administrator-controlled settings remain trusted.
**Why:** ruleset reads require Metadata read; inspecting bypass details requires
administrative write access and does not belong in routine publication.

The PR App owns signed branch commits and reviewed pull requests. Its release
branch profile requests Contents, Issues, and Pull requests write. Its issue
profile requests Issues write only. Its pull request profile requests Contents
read to validate refs, plus Issues and Pull requests write.

Neither App profile requests Workflows write. Automation stops before it
commits a `.github/workflows/**` change. Land these changes through signed local
main or the canonical Keel cascade.

Every App token action requires an explicit repository list. Callers must name
only the repositories needed for that token.

The CI fix workflow uses the Release App for code-only default-branch writes.
It uses the PR App for non-default repair branches and pull requests. It uses
the workflow token only to list and watch Actions runs.

The weekly update workflow uses the Release App read profile for keel payload
hydration. It uses the PR App branch profile for the `weekly-update` ref. It
uses the PR App metadata profile for labels and pull requests.

A repository secret selects the App credentials. It cannot grant an App
permission. The enterprise installations apply to the complete `example-org`
organization. Do not create or repair an installation in one repository.

Inspect the inventory and open the current repository's GitHub settings:

```sh
pnpm run setup:ci:remote --json
pnpm run setup:ci:remote --open secrets
pnpm run setup:ci:remote --open variables
```

Without a migration option, the command shows declared inputs and settings links only.
It does not verify availability or change stored values.

Migrate a declared repository variable into a secret when correcting public storage:

```sh
pnpm run ci:remote:variables:migrate KEEL_PR_CLIENT_ID --json
```

Migration retains an existing repository secret. Otherwise, it supplies the variable value through protected process input.
It verifies secret metadata before deleting the variable. Errors and results contain no credential values.
Keep the authoritative value in 1Password.

For an inherited organization variable, use `--source organization`.
The command copies the value into a repository secret and verifies its presence.
It retains existing repository or inherited secrets and does not change organization settings.
Organization variables remain until an authorized administrator removes them.

Retire a repository App client ID secret after the organization secret becomes authoritative:

```sh
pnpm run ci:remote:secrets:retire KEEL_PR_CLIENT_ID --repository example-org/example-repository --json
```

The command accepts only declared App client ID names in the catalog's organization.
It verifies the secret exists, deletes it, then verifies its absence.

## Local CI credentials

Local CI has no built-in credential values. Obtain declared inputs through
approved 1Password references or the OS keychain. Keep identifier values private,
with the same storage and output controls as other credentials.

List the selected workflow's required inputs before starting Local CI:

```sh
pnpm run ci:local --workflow .github/workflows/ci-gates.yml --requirements --requirements-file
```

The command prints JSON and saves `.cache/vowen/local-ci/requirements.generated.json`.
Omit `--requirements-file` to print without writing. The report derives credential
names from the selected workflow. It lists credential sources and runner
prerequisites without reading secret values. It does not
verify credentials or inspect nested actions and reusable workflows.

The JSON is a requirements report, not a secret store or runner configuration.
The runner reads `.env.local-ci`; `.env.run-local-ci` is not a supported filename.
Keel credential setup uses environment variables or Sockeye instead of secret files.

Use Sockeye from an attached terminal, including iTerm2, to authorize one
workflow:

```sh
pnpm run ci:local --sockeye --workflow .github/workflows/ci-gates.yml
```

The explicit workflow replaces the script's default discovery selection.
The wrapper requests the workflow's declared credential names, binds its
workflow and runner files, and launches the approved child through Sockeye.
Secret values stay outside the wrapper. The child runs in the foreground so
temporary Docker configuration remains available until it exits.

Sockeye must be installed on `PATH`, or selected with the absolute
`KEEL_SOCKEYE_BIN` path outside the repository being authorized. Sockeye is
pre-release. Installation and an interactive Touch ID check remain necessary
before using this mode.

Run local setup from the keel repository:

The `setup:github:app` source option accepts `one-password`, `1password`, and `op`.

The `setup:credentials` source option accepts the same three spellings.

`pnpm run setup:github:app --role pr --source 1password` imports the PR App's
client ID and private key through the same attended setup. Select `--role release`
for the Release App. Omit `--source` to choose 1Password import or hidden Keychain
entry. Local staging commands use these protected credentials through Sockeye;
they do not print private keys or copy them into local configuration files.

```sh
pnpm run setup:ci:local --list
KEEL_SOCKEYE_CHECKOUT=/absolute/path/to/sockeye pnpm run setup:ci:local KEEL_API_TOKEN_FOR_CLI_AND_SFW
```

`KEEL_SOCKEYE_CHECKOUT` selects the trusted Sockeye checkout. The command
validates its origin, clean state, and fetched default-branch revision before forwarding setup to Sockeye in an attached terminal.
Setup supports a one-time
1Password import or hidden terminal entry into its Keychain storage. Existing
credentials in another application's Keychain slot require explicit setup.
Import a client ID without writing it to a local file:

```sh
KEEL_SOCKEYE_CHECKOUT=/absolute/path/to/sockeye pnpm run setup:ci:local KEEL_PR_CLIENT_ID --source one-password
```

Authorize 1Password access from the terminal that will perform setup:

```sh
pnpm run setup:1password --account <account-address-or-id>
```

Add `--bind-otp` to select one GitHub login item for an exact username. Setup
checks the item's username and website and requires one OTP field. It stores
only the 1Password account, vault, item, and field IDs with the GitHub identity.
The browser bridge sends the current code through a transient operation and
returns only its status. Use attended OTP entry when the browser cannot confirm
the exact GitHub account.

Enable 1Password desktop app CLI integration and approve its terminal access
request. This authorization is separate from Sockeye's Touch ID approval.
New terminal sessions may require approval again. See
[1Password's terminal authorization model](https://developer.1password.com/docs/cli/app-integration-security/).
The local credential flow resolves the `op` executable and requests
authorization without returning credentials. Both setup paths use this
behavior. An authorization failure stops setup instead of being reported as a
missing credential.

Runtime access uses Sockeye's Keychain authorization. Do not create environment
files or paste credentials into command arguments. GitHub App identifiers and
Apple account identifiers use this same private storage path.

## Local credential identities

Use `pnpm run setup:credentials --list` to list credential definitions.
Run `pnpm run setup:credentials <definition...>` in a terminal to select accounts and import credentials.
Use `setup:github:app` for an App credential pair; both bindings activate together.

Use the [private GitHub App setup guide](../development/private-github-apps.md)
to create separate least-privilege Apps for your release and PR workflows.

The local OS identity owns the profile. Its username is not a provider username.
Choose `personal` or `keel-security` separately from the provider account.
Both scopes remain private to the current OS user.
Personal GitHub access to an organization does not change credential ownership.
Personal and work Slack accounts use explicit workspace IDs and provider user IDs.
Employee names, email addresses, vault locations, and exceptions belong only in private local state.

The canonical catalog lives in `scripts/vowen/auth/catalog.mts`.
`paths/auth.mts` resolves private metadata through Keel Lib's user-state helper.
Managed Keychain services use `<os-user>/<scope>/<provider>/<realm>/<purpose>`.
The Keychain account identifies the provider account. One builder encodes each service segment.
Sockeye uses an opaque binding ID within its protected native store.
Vendor clients retain their own storage contracts; setup does not copy their refresh tokens.

Setup retains the 1Password source and never deletes another account's credentials.
An interrupted import reports an operation ID.
`pnpm run credentials:migrate <operation-id>` inspects its metadata.
Add `--apply` to resume attended import and protected verification.
The selected profile changes only after every credential in the group is stored successfully.
GitHub App pairs must select the same provider identity.
For supported provider login, setup can select a managed account before authentication.
That binding remains `selected` until login stores and verifies the credential.
Setup distinguishes selected, stored, and provider-verified credentials.

`pnpm run doctor:credentials --json` checks metadata without reading secret values.
`pnpm run credentials <definition...> --exec <command> [args...]` requests protected injection for one command.
The broker approves the exact command and binding IDs.
`keel-api-token` injects the selected Keel API token through the same broker.
Security-tool bootstrap retains its existing keel-owned token slots until an explicit migration replaces their consumers.
Bootstrap does not read or delete Keel CLI's vendor-owned slots.
Hooks and prepare must not search vaults or open authentication prompts.
Catalog checks run without reading the operator's profile or credentials.

## Initial setup + rotation

- **Initial setup:** `node .claude/hooks/vowen/setup-security-tools/install.mts` (prompts + persists via macOS Keychain / Linux libsecret / Windows CredentialManager).
- **Rotation:** `node .claude/hooks/vowen/setup-security-tools/install.mts --rotate`. TTY-muted prompt, overwrites the keychain entry unconditionally, ignores stale dotfile / env-var lookup. This is the ONLY correct rotator. Suggesting any other path (`socket login`, hand-editing `~/.sfw.config`, `export KEEL_API_TOKEN=…` in a shell rc) is a token-hygiene violation.

The Stop-hook flags broken sfw shims, free-vs-enterprise edition drift, and 401-rejection patterns from the last assistant turn (enforced by `.claude/hooks/vowen/setup-security-tools/`).

### Scoped install entrypoints

Four entrypoints share the umbrella installer library for operators who want partial installs:

- `.claude/hooks/vowen/setup-firewall/`: sfw only, `--rotate` honored.
- `.claude/hooks/vowen/setup-claude-scanners/`: AgentShield + zizmor.
- `.claude/hooks/vowen/setup-basics-tools/`: TruffleHog + Trivy + OpenGrep + uv.

## Never call platform keychain CLIs from Bash

`security find-generic-password` (macOS), `secret-tool lookup` (Linux), `Get-StoredCredential` (Windows PowerShell), `keyring get` (cross-platform) all surface a UI auth prompt on the user's screen. That prompt fires _per call_, so a hook chain that reads the keychain three times costs three prompts. The token is already cached in process memory after the first resolution (see [`api-token.mts`](../../../scripts/vowen/setup/security/lib/api-token.mts) module-scope cache). Read it from `findApiToken()` or `process.env.KEEL_API_KEY` / `KEEL_API_TOKEN` instead.

Writes (`security add-generic-password`, `secret-tool store`, `New-StoredCredential`) and deletes are allowed. They happen during operator-driven setup / rotation, never on hot paths. Bypass: `Allow blind-keychain-read bypass` (enforced by `.claude/hooks/vowen/no-blind-keychain-read-guard/`).

## Personal-path placeholders

When a doc / test / comment needs to show an example user-home path, use the canonical platform-specific placeholder so the personal-paths scanner recognizes it as documentation: `/Users/<user>/...` (macOS), `/home/<user>/...` (Linux), `C:\Users\<USERNAME>\...` (Windows). Don't drift to `<name>` / `<me>` / `<USER>` / `<u>` etc. The scanner accepts anything in `<...>`, but a keel-wide audit relies on the canonical strings being grep-able. Env vars (`$HOME`, `${USER}`, `%USERNAME%`) also satisfy the scanner.

## Keel API token env var

Two layers, on purpose:

1. **Keel-canonical name (forward-looking): `KEEL_API_TOKEN`.** This is what new `.env.example` files, keel docs, workflow inputs, action `env:` blocks, and CI secrets target. `KEEL_SECURITY_API_TOKEN` and `KEEL_SECURITY_API_KEY` remain accepted aliases for one cycle (deprecation grace period).

2. **Local-dev primary slot: `KEEL_API_KEY`.** Every Keel tool (CLI, SDK, sfw, keel scripts) reads `KEEL_API_KEY` without a fallback chain, so picking it as the one stored / exported slot means a single read covers the whole surface. The setup-security-tools install hook stores the token under keychain account `KEEL_API_KEY` and exports `KEEL_API_KEY` from the `~/.zshenv` shell-rc-bridge block. Bootstrap hooks read both: `KEEL_API_KEY` first, `KEEL_API_TOKEN` as a forward-canonical fallback. A consumer setting either works.

Don't confuse any of these with `KEEL_CLI_API_TOKEN` (keel-cli's separate setting).

## Clipboard + screen capture

The system clipboard and the screen are exfiltration surfaces. Two separate
concerns:

<details>
<summary><b>Detail</b> - Our code</summary>

**Our code.** A script or hook must never READ the clipboard (a `pbpaste` /
`wl-paste` / `xclip -o` / `xsel` CLI) or emit an OSC-52 escape from source, or
capture the screen (`screencapture` / `scrot` / `grim` / `import` /
`snippingtool`). Reading pulls a secret or another app's copied data into the
agent's context; writing TO the clipboard (e.g. `pbcopy` to hand the operator a
snippet) is a deliberate, visible action and is allowed. The
`no-clipboard-access-guard` and `no-screenshot-guard` PreToolUse hooks block
these at edit/run time; bypass with `Allow clipboard-access bypass` /
`Allow screenshot bypass` for a genuine operator-driven need.

Writing a user-run snippet to the clipboard is the sanctioned path, not a
violation: `clipboard-snippet-nudge` (PostToolUse, macOS-only, non-blocking)
suggests `pbcopy < <file>` when a run/paste script lands in the session
scratchpad, so the user pulls it off the clipboard instead of copying it out of
the scrolling terminal.

**The Claude Code client (separate from our code).** The TUI auto-copies on
mouse-selection and emits an OSC-52 clipboard escape on each copy (verified in
the client's `setClipboard` path). iTerm2 denies OSC-52 by default and shows a
"terminal attempted to access the clipboard" banner. This is the client, not
keel tooling, so the guards above do not affect it. The fix is the
`copyOnSelect: false` global setting in `~/.claude.json` (a global-only config
key, read via `getGlobalConfig()`; a project-scoped or `settings.json` value is
ignored). The `setup-claude-config` install step writes it and the
`agent/config-is-hardened` check verifies it stays set. With it off, `ctrl+c`
and `/copy` still copy; only auto-copy-on-select stops.

</details>

## npm-family 2FA: browser auth, never `--otp`

npm-family auth commands (`npm` / `pnpm` / `yarn` publish, login, access, dist-tag, unpublish, deprecate, owner) prompt for the 2FA one-time code. **Never pass it as a flag** - `npm publish --otp=123456` (or `--otp 123456`) writes the one-time code into:

- **shell history** (`~/.zsh_history`, `~/.bash_history`),
- **the process list** - `ps` shows full argv to any local user,
- **CI logs** - the command line is echoed.

A one-time code in any of those is a leaked secret. It is also a worse UX than the browser flow.

**Local (interactive): browser auth.** Re-run with `--auth-type=web`:

```bash
npm publish --access public --auth-type=web
```

npm opens the browser to approve the publish + 2FA - no code touches the command line.

**CI (non-interactive): a granular automation token.** Authenticate with a granular npm automation token exposed via the `NODE_AUTH_TOKEN` env var (set from a secret), never `--otp`.

The `no-npm-otp-flag-guard` PreToolUse hook blocks any `npm`/`pnpm`/`yarn` command carrying an `--otp` flag (in either `--otp=<code>` or `--otp <code>` form); bypass with `Allow npm-otp-flag bypass` for a genuine operator-driven need (effectively never). The CLAUDE.md bullet is also doctrine: the assistant must never _suggest_ `--otp` in prose - recommend `--auth-type=web` instead.

## Cross-repo path references

`../<keel-repo>/...` (relative escape) and `/<abs-prefix>/projects/<keel-repo>/...` (absolute sibling-clone) are both forbidden. Either form hardcodes a clone-layout assumption that breaks in CI / fresh clones / non-standard checkouts. Use a Vowen-local helper when its implementation exists. Describe missing cross-repository behavior as a contract until a local implementation is available. The `cross-repo-guard` PreToolUse hook blocks both path forms at edit time; the git-side `scanCrossRepoPaths` gate catches commits/pushes too.
