# AI balancer login and launch

Provider terms vary by provider, route, and account. Read the
[provider policy index](ai-balancer/providers/index.md) before sending private
content through a configured provider.

Connect a provider with `pnpm run ai-balancer:auth`. The interactive menu lists providers and selects the default login method. Use `pnpm run ai-balancer:auth list` to print the catalog.

<!-- code-is-law: allow-shell -->
```sh
pnpm run ai-balancer:auth openai
pnpm run ai-balancer:auth openai --method chatgpt-headless
pnpm run ai-balancer:auth anthropic
pnpm run ai-balancer:auth fireworks-ai
pnpm run ai-balancer:auth synthetic
pnpm run ai-balancer:auth typesafe
pnpm run ai-balancer:auth github-copilot
```

OpenAI browser and device login use `codex login`; the balancer's Codex shim consumes that credential and handles refresh. Fireworks browser login creates a dedicated vowen API key and saves it with the selected account in the OS credential store. FireConnect is not required. OpenAI login requires Codex. API key prompts hide input. Other provider keys are saved in the OS keychain slots the balancer reads; OpenAI API keys go through `codex login --with-api-key`. For supported providers, piped keys use `--method key --stdin`. TypeSafe requires hidden terminal input and rejects `--stdin`. Keep keys out of command arguments and shell history. Refresh a supervised balancer after rotating a key.

TypeSafe is a structured judgment provider. It does not join the text-generation fallback ladder. The balancer exposes System One at `http://127.0.0.1:7778/typesafe`. Vowen callers use the typed judgment client at `POST /typesafe/v1/judgments/<profile>`. The client requires a versioned profile, provenance, revision, inspected state paths, and an atomic Noul, Choice, or Score rubric. It snapshots plain JSON, scans the final payload for credentials, applies shared request and token budgets, and validates every answer against the submitted rubric. Missing credentials return `unconfigured` before the client reserves budget or constructs the payload. The proxy accepts direct System One requests at `POST /typesafe/v1/systemone` and model reads at `GET /typesafe/v1/models`. It authenticates the local client before it reads a provider key, replaces the local capability with the TypeSafe key, and sends requests only to `https://api.typesafe.ai`. The calibrated model remains pinned to `jev-1.13.0`.

The balancer forwards conversation history without Jev compaction. Claude, Codex, and OpenCode retain their native context handling. The `.vowen/scripts/ai/balancer/jev/` directory supports offline classifier experiments; it does not change proxy requests.

Run `pnpm run ai-balancer:doctor` to verify the secured models route without application input. Run `pnpm run ai-balancer:doctor --fix` to create a missing local capability and refresh the supervised service. The direct route sends the request state and questions under the account's ordinary terms. Keep credentials, system prompts, headers, and unrelated context out of requests. Apply the [TypeSafe provider policy](ai-balancer/providers/typesafe.md) before sending content.

Choose routing before the client reads its configuration:

```sh
pnpm run ai-balancer on
pnpm run ai-balancer run claude
pnpm run ai-balancer run codex
pnpm run ai-balancer run opencode
pnpm run ai-balancer off
```

`on` and `off` save the repository preference in `.claude/settings.local.json` and remove recognized stale balancer routing. Balanced launches start or reconnect to the local proxy and pass routing settings to the child process.

The launcher removes recognized balancer URLs and aliases while preserving unrelated settings. Malformed settings stop the launch before repair. Use `off` before a plain client launch to remove persistent routing written by earlier hooks. `status` reports the repository preference. Client arguments follow the client name; headless Claude calls require explicit tool and permission flags.

| Harness    | Balanced configuration                                                             |
| ---------- | ---------------------------------------------------------------------------------- |
| `claude`   | Anthropic Messages, with a process-local settings overlay.                         |
| `codex`    | HTTP Responses through a process-local custom provider.                            |
| `opencode` | Version-aware provider settings and a private `--standalone` server for version 2. |

Codex keeps its existing home, authentication, and project configuration. Balanced launches select the balancer's Sonnet role and disable hosted web search, explicit reasoning effort, and reasoning summaries. The adapter translates text, images, function calls, tool results, and streamed responses through the same provider policy as Claude. Server-side response storage, opaque encrypted replay, and unsupported hosted tools are unavailable. Select `off` before launch for native provider features. The launcher does not rewrite Codex's persistent provider configuration.

OpenCode server/config overrides conflict with process-local routing and are rejected. Balanced launches also reject model overrides that can select another provider. Provider restrictions must permit `socket-balancer`; the launcher reports conflicting restrictions for review. The launcher probes the selected `opencode` executable before creating settings. Version 1 uses `provider` / `options`; version 2 uses `providers` / `settings` and a private `--standalone` server.

## Installing and updating harnesses

The vowen tool catalog pins native harness releases and platform hashes. Codex uses GitHub release archives. Claude uses its official native distribution. OpenCode version 2 uses official npm platform archives with SHA512 integrity. The installer extracts the native executable without installing npm packages or running their scripts.

```sh
pnpm run setup:ai-clients check
pnpm run setup:ai-clients install codex claude opencode
pnpm run update
```

Installation downloads the pinned artifact, verifies its integrity, and activates a launcher in the vowen tool rack. Codex retains its complete release package, including companion binaries. Balancer launches and authentication commands resolve managed harnesses first. The setup command prints the directory to add to `PATH` for plain harness commands. Discovering new Claude pins requires `gpg` to verify the publisher's signed native manifest.

`pnpm run update` advances approved pins through the existing external-tools lane, then updates harnesses previously installed through `setup:ai-clients`. Preview mode changes neither pins nor installed binaries. Each release gets a separate rack directory; activation changes the launcher for future processes. Running harnesses continue using their current binary. Managed launchers disable vendor auto-updaters so the vowen catalog controls upgrades.

OpenCode keeps its approved version 1 archive while version 2 completes the seven-day soak. The updater measures that window from the latest publication in the required platform set. It retains the verified candidate while newer releases arrive, then promotes the candidate after the window. Both versions use the `opencode` command.

## GitHub Copilot

Copilot login displays a GitHub verification URL and device code. Complete authorization with the GitHub account that owns the Copilot seat. The completed grant is stored in the OS keychain; the balancer sends it to the account's validated Copilot endpoint. A revoked grant requires another login. This adapter supports GitHub.com device login and chat-completions models.

Select Copilot when installing the service:

```sh
AI_BALANCER_PRIMARY_PROVIDER=github-copilot AI_BALANCER_COPILOT_PAID=1 pnpm run ai-balancer:service install
pnpm run ai-balancer run claude
```

`AI_BALANCER_COPILOT_PAID=1` declares that the configured account has a paid seat, as required by the vowen's existing provider policy. Without it, the paid-provider gate rejects Copilot for ordinary work. Copilot is not added to the automatic fallback ladder.

Claude model requests default to Copilot's `gpt-4.1`. Set `AI_BALANCER_COPILOT_MODEL` when installing the service to use another chat-completions model available to the account. Responses-only models are outside this adapter. Explicit `github-copilot/<model>` requests select that native model when no override is configured.

## Refreshing a running balancer

Vowen installation and sync commands put updated code on disk. The balancer can detect those changes while serving requests:

- `AI_BALANCER_UPDATE=notify` is the default. It reports available code changes and waits for an explicit refresh.
- `AI_BALANCER_UPDATE=auto` requests a refresh after the installed source fingerprint is stable across two checks and the updated entrypoint passes a local import check.
- `AI_BALANCER_UPDATE=disable` disables automatic update checks. Explicit refresh remains available.

Set the policy in the environment used to install the service, alongside the desired provider configuration. The service retains that policy across restarts.

```sh
pnpm run ai-balancer:refresh
```

Refresh waits for active responses to finish, then exits so the supervisor starts a replacement. It does not terminate streams to meet a deadline. The command reports whether a replacement answered health or the request is still pending. A short reconnect gap can occur between processes; a continuously busy proxy may defer refresh. A supervised refresh also reloads cached credentials when the source code has not changed.

The health response includes the loaded source fingerprint, instance identity, update policy, pending state, and active request count. Refresh requests target that instance through a private runtime file. Safe refresh requires verified ownership by macOS `launchd` or Linux `systemd`. An unmanaged proxy or unsupported supervisor reports that refresh is unavailable. An older proxy without refresh support needs an initial service reinstall after its active sessions finish.

The update policies and service identity checks follow OpenCode's approach. Stable-source checks and waiting for active responses are balancer-specific behavior; OpenCode's background installer and terminal-preserving service handoff are separate mechanisms. This refresh command loads code already installed by vowen; it does not download packages or pull Git branches.

Fireworks uses a browser callback on `localhost:18000`. For SSH sessions, forward port 18000 before opening the printed URL, or use `--method key`. Tenant SSO accounts can use API-key login. The browser flow uses PKCE, lets you select an account, and verifies the minted key before saving it. OAuth tokens stay in memory. If saving fails, vowen restores the prior credentials and attempts to revoke the new key. Manage successfully saved vowen keys in the Fireworks console.

## Savings estimate

Run `pnpm run ai-balancer:savings` to compare the last 30 days of recorded
balancer use with the current Anthropic default model. Add `--json` for one
machine-readable report object.

The report reprices the same recorded input, output, cache-read, and cache-write
tokens on both routes. It uses the current pricing snapshot and names the
derived Anthropic baseline. It reports comparable request and token coverage.
Rows without both prices are excluded from both totals. Plan-billed rows remain
unpriced because a subscription is not zero-cost token use.

Cache reads use the published cached-input price or provider multiplier. Cache
writes use the standard input price because the ledger has no cache duration.
The result is a counterfactual list-price estimate. It is not an invoice,
historical billed cost, or proof of equal tokenization. Upstream retries absent
from the ledger are also absent from the estimate. Negative savings remain
visible.

The estimate accepts only ledger rows that record the dispatched provider and
wire model. It lists older rows as `legacy-attribution` exclusions because
their requested model can differ from the model that served the response.

TypeSafe Jev rows are typed judgments. The report excludes them from
generative-model savings and lists them with the other exclusions.

## Blocked providers and models

Moonshot, Kimi, and identifiable aliases are blocked. The rule includes model IDs offered through resellers, provider names, and matching endpoint domains. It applies to saved selections, live and cached model lists, picker choices, primary routes, fallback routes, and image assessment. Fireworks, OpenCode Go/Zen, and Synthetic routes apply the same restriction. Rejected requests must not reach a provider.

The shared policy is `.vowen/scripts/ai/balancer/provider-policy.mts`. String model lists use `filterAllowedModelIds`; selection and routing checks use the same predicate. Extend that policy and its unit tests when another identifiable alias appears. A different display name does not establish a model's origin; unknown affiliations require review.

At prompt submission, the existing `model-policy-guard` warns about blocked models, providers, or endpoints in effective Claude settings and routing environment fields. The warning does not inspect discussion text or print credentials. It does not replace the routing block.

This is the vowen's provider restriction. Anthropic reports that Moonshot forwarded customer requests to Claude and collected some exchanges for training. [Anthropic threat intelligence report](https://www.anthropic.com/threat-intelligence-report-september-2026)
