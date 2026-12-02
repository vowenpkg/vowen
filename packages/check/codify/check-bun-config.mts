#!/usr/bin/env node
/**
 * @file Enforce Bun configuration security & determinism (`bunfig.toml`):
 *   forbid disabling lockfiles (`frozenLockfile = false`, `lockfile = false`,
 *   `saveTextLockfile = false`), plaintext `http://` registry URLs,
 *   uncontrolled `auto = "force"` auto-install, and `telemetry = true`.
 */

import { definePresenceLineChecker } from './rule-engine.mts'
import type { LineRuleViolation, PresenceCheckSummary } from './rule-engine.mts'
import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type BunConfigRule =
  | 'bun-lockfile-disabled'
  | 'bun-plaintext-registry'
  | 'bun-auto-install-force'
  | 'bun-telemetry-enabled'

export type BunConfigViolation = LineRuleViolation<BunConfigRule>
export type BunConfigSummary = PresenceCheckSummary<BunConfigRule>

const checker = definePresenceLineChecker<BunConfigRule>({
  id: 'bun-config',
  label: 'Bun config',
  file: 'bunfig.toml',
  commentStyle: 'hash-inline',
  rules: [
    {
      rule: 'bun-lockfile-disabled',
      re: /^(?:frozenLockfile|lockfile|saveTextLockfile)\s*=\s*false\b/iu,
      message: 'Do not disable Bun lockfile determinism in bunfig.toml.',
    },
    {
      rule: 'bun-plaintext-registry',
      re: /\bregistry\s*=\s*['"]http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
      message: 'Use https:// for remote registries in bunfig.toml.',
    },
    {
      rule: 'bun-auto-install-force',
      re: /^auto\s*=\s*['"]force['"]/iu,
      message:
        'Avoid auto = "force" in bunfig.toml; declare dependencies explicitly.',
    },
    {
      rule: 'bun-telemetry-enabled',
      re: /^telemetry\s*=\s*true\b/iu,
      message: 'Keep telemetry disabled (telemetry = false) in bunfig.toml.',
    },
  ],
})

export const checkBunConfigText = checker.checkText
export const checkBunConfig = checker.check
export const runCheckBunConfigCli = checker.runCli

const meta: ScriptMeta = {
  describe:
    'Enforce bunfig.toml security and determinism (lockfiles, HTTPS registries, no auto="force", telemetry off)',
  help: 'Usage: node check-bun-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckBunConfigCli, meta)
}
