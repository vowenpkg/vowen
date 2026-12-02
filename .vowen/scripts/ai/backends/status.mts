#!/usr/bin/env node
/*
 * @file Report which AI fallback backends are reachable on this dev machine —
 *   the chain Claude routes to when Anthropic is unavailable (codex for
 *   review/diagnosis; Fireworks + Synthetic open-weight models via opencode for
 *   code + bulk). Dogfoods the local `ai/backends` registry
 *   (`detectAvailableBackends` = which CLIs are on PATH) and reads each backend's
 *   own auth home WITHOUT triggering a keychain/login prompt: Codex's
 *   `$CODEX_HOME/auth.json` (default `~/.codex/auth.json`), OpenCode's
 *   `auth list`, and the `ANTHROPIC_API_KEY` env slot. Also reports the keyless
 *   local tier: the `aiah` CLI from
 *   aiahpkg/aiah, which runs single-shot summary-class tasks
 *   against on-device backends with no key at all (_shared/aiah.mts). The
 *   aiah row probes bin presence only — `aiah backends` prints the
 *   per-backend detail without this script guessing at Chrome state.
 *   INFORMATIONAL by design — these backends are dev-only (CI carries
 *   the Claude key only; see _shared/multi-agent-backends.md), so absence is not
 *   a failure and the default exit is 0. Pass `--require <codex|fireworks|
 *   synthetic|anthropic|local>`, repeatable, comma-ok, to fail loud (exit 1)
 *   with the exact `codex login` / `opencode auth login` fix when a backend you
 *   depend on is not ready. Invocation: node .vowen/scripts/ai/backends/status.mts
 *   [--require codex,fireworks].
 */

import { getScriptArgs } from '../../process/script-output.mts'

export const scriptMeta = {
  describe:
    'Report which AI fallback backends (codex, fireworks, synthetic, anthropic, local) are reachable',
  help: 'Usage: node .vowen/scripts/ai/backends/status.mts [--require <codex|fireworks|synthetic|anthropic|local>] [--json]',
}
import { existsSync } from 'node:fs'
import path from 'node:path'

import { detectAvailableBackends } from './index.mts'
import { getScriptLogger } from '../../process/script-output.mts'

import { spawn } from '../../process/child-process.mts'
import { CODEX_HOME } from '../../paths.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { resolveAiahBin } from '../aiah.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import { getEnvValue } from '../../env/rewire.mts'

const logger = getScriptLogger()

/**
 * The probed machine state the summarizer turns into per-backend statuses.
 * Gathered once (async I/O) and passed in so the summarizer stays pure +
 * testable.
 */
export interface BackendProbe {
  readonly anthropicKeyed: boolean
  readonly codexAuthed: boolean
  readonly installed: ReadonlySet<string>
  readonly aiahBin: string | undefined
  readonly opencodeProviders: ReadonlySet<string>
  /**
   * Providers whose credential is stored but was REJECTED by a live API call. A
   * provider here is NOT ready, even though it appears in `opencodeProviders`:
   * a credential that exists is not a credential that works, and reporting
   * "ready" from presence alone is a false green — the operator learns the
   * credential is bad only when a request fails.
   */
  readonly rejectedProviders: ReadonlySet<string>
}

/**
 * One fallback path's readiness. `key` is the `--require` token; `fix` is the
 * copy-paste remedy when `ready` is false.
 */
export interface BackendStatus {
  readonly fix: string | undefined
  readonly key: string
  readonly label: string
  readonly ready: boolean
}

/**
 * Readiness for the codex CLI: installed AND logged in, in that order.
 */
function describeCodexBackend(probe: BackendProbe): BackendStatus {
  const installed = probe.installed.has('codex')
  return {
    key: 'codex',
    label: 'Codex (review / diagnosis)',
    ready: installed && probe.codexAuthed,
    fix: !installed
      ? 'install the codex CLI, then: codex login'
      : probe.codexAuthed
        ? undefined
        : 'codex login',
  }
}

/**
 * Readiness for one provider opencode fronts. Ready only when opencode is
 * installed, the provider is authed, and the credential was not rejected by a
 * live call — a stored credential that the API refuses is a false green.
 */
function describeOpencodeProviderBackend(
  probe: BackendProbe,
  key: string,
  label: string,
  displayName: string,
): BackendStatus {
  const hasOpencode = probe.installed.has('opencode')
  const authed = probe.opencodeProviders.has(key)
  const rejected = probe.rejectedProviders.has(key)
  return {
    key,
    label,
    ready: hasOpencode && authed && !rejected,
    fix: !hasOpencode
      ? 'install opencode (per-developer), then: opencode auth login'
      : !authed
        ? `opencode auth login  # then select ${displayName}`
        : rejected
          ? `opencode auth login  # credential rejected by the API — re-auth ${key.charAt(0).toUpperCase()}${key.slice(1)}`
          : undefined,
  }
}

/**
 * Turn the probe into the ordered readiness list for each fallback path. Pure —
 * no I/O — so a test drives it with a synthetic probe.
 */
export function summarizeAiBackends(probe: BackendProbe): BackendStatus[] {
  return [
    {
      key: 'anthropic',
      label: 'Anthropic (primary — Claude)',
      ready: probe.anthropicKeyed,
      fix: probe.anthropicKeyed
        ? undefined
        : 'export ANTHROPIC_API_KEY (CI). Interactive sessions use their own auth — informational only.',
    },
    describeCodexBackend(probe),
    describeOpencodeProviderBackend(
      probe,
      'fireworks',
      'Fireworks via opencode (code fallback — kimi-k2p7-code / glm-5p2)',
      'Fireworks AI',
    ),
    describeOpencodeProviderBackend(
      probe,
      'synthetic',
      'Synthetic via opencode (cross-provider backup — Kimi-K2.7-Code / GLM-5.2)',
      'Synthetic',
    ),
    {
      key: 'local',
      label:
        'Local keyless via aiah (summary-class — Gemini Nano / llama-server / simulator)',
      ready: probe.aiahBin !== undefined,
      fix:
        probe.aiahBin !== undefined
          ? undefined
          : 'link the aiah CLI from aiahpkg/aiah or set AIAH_BIN; `aiah backends` then shows per-backend readiness',
    },
  ]
}

/**
 * Read which providers opencode has authed by parsing `opencode auth list`.
 * Lenient substring match against the provider display names — opencode prints
 * a formatted tree, not JSON. Returns an empty set when opencode is absent or
 * the call fails, reported as unauthed, never a crash.
 */
export async function readOpencodeProviders(): Promise<Set<string>> {
  const found = new Set<string>()
  try {
    const result = await spawn('opencode', ['auth', 'list'], {
      stdioString: true,
    })
    const out = (
      typeof result.stdout === 'string' ? result.stdout : ''
    ).toLowerCase()
    if (out.includes('fireworks')) {
      found.add('fireworks')
    }
    if (out.includes('synthetic')) {
      found.add('synthetic')
    }
  } catch {
    // opencode missing or `auth list` failed — leave empty.
  }
  return found
}

/**
 * The full provider name `opencode models` takes, mapped from the short name
 * `readOpencodeProviders` stores. `opencode models fireworks` answers "Provider
 * not found"; `opencode models fireworks-ai` returns the list. Without this
 * mapping the live probe would report every provider as rejected even with a
 * working credential.
 */
const PROBE_PROVIDER_NAME: Readonly<Record<string, string>> = {
  fireworks: 'fireworks-ai',
  synthetic: 'synthetic',
}

/**
 * Probe whether a provider's stored credential actually authenticates, by
 * asking it for a models list. A credential that exists but is expired or
 * rejected returns an empty list or an error; either way the provider is not
 * ready. This is the difference between "ready" and "a credential is on file":
 * the operator should not learn a credential is bad only when a request fails.
 */
export async function probeProviderAlive(provider: string): Promise<boolean> {
  const probeName = PROBE_PROVIDER_NAME[provider] ?? provider
  try {
    const result = await spawn('opencode', ['models', probeName], {
      stdioString: true,
      timeout: 5000,
    })
    const out = typeof result.stdout === 'string' ? result.stdout.trim() : ''
    // A non-empty models list means the credential authenticated. An empty list
    // or an error means it did not — either way, not alive.
    return out.length > 0
  } catch {
    return false
  }
}

/**
 * Gather the machine state. The only I/O entry point; everything downstream is
 * pure. Probes each authed opencode provider with a live models-list call so a
 * credential that exists but is rejected reads as not ready, not as a false
 * green.
 */
export async function probeAiBackends(): Promise<BackendProbe> {
  const installed = await detectAvailableBackends()
  const codexAuthed = existsSync(path.join(CODEX_HOME, 'auth.json'))
  const anthropicKeyed = Boolean(getEnvValue('ANTHROPIC_API_KEY'))
  const opencodeProviders = installed.has('opencode')
    ? await readOpencodeProviders()
    : new Set<string>()
  const aiahBin = resolveAiahBin()
  // Live-probe each authed provider: a credential that exists but is rejected
  // by the API reads as rejected, not as ready. Parallel — the probes are
  // independent, so there is no reason to wait for one before starting the next.
  const aliveResults = await Promise.all(
    [...opencodeProviders].map(
      async p => [p, await probeProviderAlive(p)] as const,
    ),
  )
  const rejected = new Set<string>()
  for (const [provider, alive] of aliveResults) {
    if (!alive) {
      rejected.add(provider)
    }
  }
  return {
    anthropicKeyed,
    codexAuthed,
    installed,
    aiahBin,
    opencodeProviders,
    rejectedProviders: rejected,
  }
}

/**
 * Parse `--require a,b --require c` into the set of required backend keys.
 */
export function parseRequired(argv: readonly string[]): Set<string> {
  const required = new Set<string>()
  for (let i = 0, { length } = argv; i < length; i += 1) {
    if (argv[i] === '--require') {
      const value = argv[i + 1]
      if (value) {
        const tokens = value.split(',')
        for (
          let j = 0, { length: tokenCount } = tokens;
          j < tokenCount;
          j += 1
        ) {
          const trimmed = tokens[j]!.trim()
          if (trimmed) {
            required.add(trimmed)
          }
        }
      }
    }
  }
  return required
}

function printReport(statuses: readonly BackendStatus[]): void {
  const readyCount = statuses.filter(s => s.ready).length
  logger.log(`AI fallback backends (${readyCount}/${statuses.length} ready):`)
  for (let i = 0, { length } = statuses; i < length; i += 1) {
    const s = statuses[i]!
    logger.log(`${s.label}: ${s.ready ? 'ready' : 'NOT READY'}`)
    if (s.fix) {
      logger.substep(`fix: ${s.fix}`)
    }
  }
}

export async function main(argv: readonly string[]): Promise<number> {
  const required = parseRequired(argv)
  const probe = await probeAiBackends()
  const statuses = summarizeAiBackends(probe)
  printReport(statuses)
  const missing = statuses.filter(s => required.has(s.key) && !s.ready)
  if (missing.length) {
    logger.error(
      `Required backend(s) not ready: ${missing.map(s => s.key).join(', ')}. ` +
        'Run the fix(es) above, then re-run this command.',
    )
    return 1
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'report which AI fallback backends (codex, fireworks, synthetic, anthropic, local) are reachable on this machine',
  help: `Usage: node .vowen/scripts/ai/backends/status.mts [flags]

  --require <keys>  repeatable, comma-ok: fail (exit 1) when a named backend is not ready
                    keys: codex | fireworks | synthetic | anthropic | local`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(getScriptArgs()), SCRIPT_META)
}
/* c8 ignore stop */
