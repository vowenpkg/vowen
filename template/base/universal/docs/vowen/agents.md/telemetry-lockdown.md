# Telemetry / phone-home lockdown

Companion to the `### Supply-chain & network` rule in `template/base/universal/CLAUDE.md`.
Policy: **we never silently phone home.** Every dependency and external tool is
held to telemetry-off, enforced fail-closed at two layers, re-checked on every
software update. Package downloads are checked by Vowen PURL Guard when they
run through its package-manager shims; it is not a general network egress filter.

## The two enforcement arms

1. **Dep-surface scanner** (`.vowen/scripts/lib/telemetry-scan.mts`): name-based
   detection of known telemetry / analytics SDKs (Sentry, PostHog, Segment,
   Amplitude, Datadog, OpenTelemetry **SDK + exporters**, langfuse, Scarf,
   Bugsnag, Rollbar, …) across `pnpm-lock.yaml`, every `uv.lock`, and
   `external-tools.json` purls. Inert APIs that cannot export
   (`opentelemetry-api` with no exporter) are deliberately NOT flagged.
   - `REVIEWED_TELEMETRY` is the audited baseline. Any SDK **not** in it FAILS -
     so an SDK ADDED by a dep bump or a new tool is caught and forced through a
     human review + an explicit accept-with-reason.
   - Runs as a `check --all` gate (`.vowen/scripts/check/telemetry-deps-are-reviewed.mts`) AND
     as a Pass-4 scan in `.vowen/scripts/update.mts` (every `pnpm run update`
     re-checks the refreshed lockfile).
2. **Per-tool runtime lockdown**: a tool's OWN telemetry (not a third-party SDK,
   so invisible to the dep scanner) is forced off at the launch chokepoint. The
   shape, when a tool needs it: the installer lib writes a `bin/<tool>` wrapper
   that exports the vendor's off-switches before `exec`, a load-time invariant in
   that lib throws if the lockdown is weakened (fail-closed import), and a
   `.vowen/scripts/check/<tool>-is-telemetry-locked-down.mts` gate asserts the
   typed lockdown export rather than sniffing source. NO TOOL CURRENTLY NEEDS
   THIS: every external tool in `external-tools.json` is either telemetry-free
   or covered by `VOWEN_ENV`. Add the wrapper + gate together when one does; a
   wrapper without a gate silently rots.

## Vowen no-phone-home env (`VOWEN_ENV`)

A universal env set, `.claude/hooks/vowen/_shared/vowen-env.mts`, applied on EVERY surface to force
telemetry / update-notifier opt-outs fail-closed:

- `NO_UPDATE_NOTIFIER=1` - the npm + pnpm update-notifier registry check.
  Cross-platform, so it lives here, NOT the macOS-only auto-update list - that
  mis-scoping is why CI runners once lacked it and the auto-update gate failed
  in CI.
- `DO_NOT_TRACK=true` - the cross-tool opt-out standard
  (consoledonottrack.com), honored by GitHub CLI and the vendored Claude Code
  runtime (`prim.cjs`). It also covers future tools that read this variable.
- `GH_TELEMETRY=false` - GitHub CLI's own telemetry opt-out. It takes
  precedence over `DO_NOT_TRACK`; third-party `gh` extensions may have separate
  telemetry controls.
- `FALLOW_TELEMETRY_DISABLED=1` and `FALLOW_UPDATE_CHECK=off` - disable Fallow
  telemetry and update checks.
- `LANGCHAIN_TRACING=false`, `LANGCHAIN_TRACING_V2=false`, and
  `LANGSMITH_TRACING=false` - disable tracing in tools that use LangChain or
  LangSmith, including SkillSpector.
- `DISABLE_TELEMETRY=1` - generic opt-out (Claude Code + several CLIs).
- `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` - Claude Code's master switch
  (telemetry + error reporting + autoupdater + non-essential model calls). Set
  for completeness even though Claude Code already honors `DO_NOT_TRACK`.
- `COPILOT_OTEL_ENABLED=false` - disables GitHub Copilot CLI's OpenTelemetry
  export unless an endpoint or file exporter is separately configured. The
  shell wrapper clears those environment triggers for Copilot invocations.

One source of truth, consumed on every managed surface: `setup-security-tools`
persists it into the dev shell-rc, the shared GitHub Actions setup emits it into
`$GITHUB_ENV` for every later step in that job, and Claude's managed `env` block
applies it to the session and its child tools. `spawnAiAgent` also injects the
list into every spawned agent. Checks assert these copies stay in lockstep and
fail closed.

## AI client launchers

`pnpm run setup:ai-clients` builds Claude, Codex, and OpenCode launchers from
`VOWEN_ENV`. Setup always generates `.codex/config.toml`, including when there
is no `.mcp.json`. The project config sets all `VOWEN_ENV` values for child
shell commands and disables analytics and feedback uploads. Codex ignores
project-level `otel` settings, so the managed Codex launcher passes telemetry
exporter opt-outs as command-line configuration and disables its startup update
check. The OpenCode launcher disables its OTLP export endpoint and auto-update
check. The current [OpenCode config docs](https://opencode.ai/docs/config) do not
document a first-party CLI analytics opt-out, so the OTLP setting alone does not
establish that all OpenCode client telemetry is disabled. Recheck this when
updating OpenCode. Use managed launchers when available; launching an unmanaged
binary bypasses launcher-only controls.

GitHub Copilot CLI has no persistent project setting for its first-party client
telemetry. Its documented opt-out is `copilot --disable-client-telemetry` for
each invocation. The macOS shell-rc bridge adds that flag, clears the CLI's
OpenTelemetry environment triggers in a subshell, and forwards the user's
original options. The flag does not disable GitHub's server-side session
collection or OpenTelemetry enabled through enterprise-managed settings.

## Reviewing a finding (when the scan fails)

When adding or updating a development dependency or external tool, check its
official documentation and package/runtime behavior for telemetry, analytics,
crash reporting, and update checks. Record the finding during review. If it has
an opt-out, add the exact supported environment variable and value to
`template/base/universal/.github/actions/vowen/setup/vowen-env.json` when it
belongs on every Vowen surface; tool-specific launch-only controls belong at
that tool's launch chokepoint with a check. Keep the shared list as the source
for shell setup, CI, and spawned agents. If no opt-out exists, assess whether
the tool can be removed or its network access restricted.

1. Read the SDK's code: default-on or opt-in? what endpoint? what payload? does
   it need a key/env to ship (most do - no key = inert)?
2. Neutralize, in order of preference: drop the dep / tool; `pnpm-workspace.yaml`
   `overrides:` to a stub; an env opt-out at the launch chokepoint; a per-tool
   lockdown wrapper + gate (pattern 2 above).
3. Only if inert (no key configured, no default-on egress) AND covered by the
   repository's network policy: add it to `REVIEWED_TELEMETRY` with the exact
   reason it is tolerated. Re-review on every bump.

## Current reviewed baseline

None. No telemetry SDK is tolerated in the tree. `@rely-ai/caliber` (which
pulled in `posthog-node`) was removed - it bundled a hardcoded PostHog key as of
1.49.3 and was unused beyond a manual `score` command, so it was dropped rather
than kept behind `CALIBER_TELEMETRY_DISABLED`. Any telemetry SDK that reappears
fails `telemetry-scan` until reviewed.

## Network boundary

Vowen PURL Guard checks package downloads routed through its shims against the
PURL malware API. It does not inspect unrelated network traffic or enforce a
host allowlist. Telemetry controls must therefore be enforced by the tool's
documented settings and the repository's network policy, not by the package proxy.
