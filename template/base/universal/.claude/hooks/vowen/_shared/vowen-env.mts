#!/usr/bin/env node
/**
 * @file The universal keel environment knobs — the fail-closed
 *   no-phone-home / no-telemetry posture set on EVERY platform and surface:
 *   dev shell-rc (setup-security-tools), CI (the reusable workflow `env:`), and
 *   spawned AI agents (`spawnAiAgent` child env). Single source of truth — the
 *   shell-rc bridge, the CI workflow env, and `telemetry-env-is-disabled.mts`
 *   all derive from THIS list so they can't diverge.
 *   Distinct from the macOS-only knobs (`HOMEBREW_*` in
 *   `package-manager-auto-update.mts` / `brew-supply-chain.mts`): those are
 *   platform-gated. These are cross-platform. `NO_UPDATE_NOTIFIER` lives here
 *   (not the macOS list) precisely because npm/pnpm honor it on every OS —
 *   scoping it to macOS is why CI runners never had it and the
 *   package-manager-auto-update gate failed in CI.
 *   THE list is `.github/actions/vowen/setup/vowen-env.json`, which this module
 *   imports. It lives beside the setup action because that action reads it at
 *   runtime on a bare runner, before a thin member has hydrated its keel
 *   payload, so it must sit on a path every member tracks. This module adds the
 *   types and the two renderers; it holds no copy of the data.
 *   Listed alphabetically by name (keel `keel/sort-*` convention).
 */

import keelEnvJson from '../../../../.github/actions/vowen/setup/vowen-env.json' with { type: 'json' }

export interface KeelEnvKnob {
  // The env-var name.
  readonly name: string
  // The value that enforces the fail-closed posture (usually '1'; OpenTelemetry's
  // OTEL_SDK_DISABLED is spec'd to accept the string 'true', not '1').
  readonly value: string
  // Why it's set + which tool honors it.
  readonly note: string
}

export const KEEL_ENV: readonly KeelEnvKnob[] = keelEnvJson.knobs

/**
 * The `export NAME='value'` lines for a POSIX shell-rc, one per knob. The
 * shell-rc bridge embeds these in its managed block; kept here so the block
 * and the check derive from one list.
 */
export function keelEnvShellExports(): readonly string[] {
  return KEEL_ENV.map(knob => `export ${knob.name}='${knob.value}'`)
}

/**
 * The `NAME=value` lines for GitHub Actions `$GITHUB_ENV`, one per knob — the
 * CI counterpart of `keelEnvShellExports`. The keel setup action appends
 * these to `$GITHUB_ENV` so EVERY workflow that runs the shared setup inherits
 * the full no-phone-home posture from THIS one list — no per-workflow `env:`
 * block to hand-maintain or drift (that duplication is why a new knob like
 * OTEL_SDK_DISABLED otherwise had to be copied into ci-gates.yml,
 * release-github.yml, and every other workflow by hand).
 */
export function keelEnvGithubEnv(): readonly string[] {
  return KEEL_ENV.map(knob => `${knob.name}=${knob.value}`)
}
