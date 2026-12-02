#!/usr/bin/env node
/**
 * @file `check --all` gate: assert this machine's Homebrew is hardened to the
 *   6.0.0 supply-chain posture — installed brew >= 6.0.0 AND the two opt-in
 *   controls (HOMEBREW_REQUIRE_TAP_TRUST, HOMEBREW_CASK_OPTS=--require-sha) are
 *   set. An older or unhardened brew can evaluate untrusted third-party tap
 *   code or install an unchecksummed cask — a supply-chain hazard. The env
 *   knobs live outside the repo, shell rc, so they drift per machine; this
 *   gate catches the drift. Shares ALL detection with the point-of-use
 *   `.claude/hooks/vowen/brew-supply-chain-is-hardened-at-edit/` and the
 *   `setup-security-tools` installer via `_shared/brew-supply-chain.mts` (code
 *   is law, DRY — the three never diverge). A machine without brew (`absent`)
 *   is informational, never a failure — CI runners legitimately lack brew. Exit
 *   codes: 0 — brew hardened, or absent; 1 — brew present but unhardened
 *   (drift). The fix is printed; `setup-security-tools` sets the env knobs,
 *   `brew upgrade` clears the floor.
 */

import { runMain } from '../process/main/run.mts'
import { isMainModule } from '../process/is-main-module.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import process from 'node:process'

import { getScriptLogger } from '../process/script-output.mts'

import {
  BREW_MIN_VERSION,
  detectBrewSecurity,
} from '../../../packages/ai/catalog/hooks/vowen/_shared/brew-supply-chain.mts'

const logger = getScriptLogger()

export function main(): void {
  const status = detectBrewSecurity()

  if (status.state === 'absent') {
    logger.log('  --  homebrew: brew not on PATH (not applicable)')
    process.exitCode = 0
  } else if (status.state === 'hardened') {
    logger.log(`  ok  homebrew: ${status.reason}`)
    process.exitCode = 0
  } else {
    logger.error('')
    logger.error(
      `[brew-supply-chain] Homebrew is not hardened: ${status.reason}`,
    )
    if (!status.versionOk) {
      logger.error(
        `    fix: brew update && brew upgrade  (to >= ${BREW_MIN_VERSION})`,
      )
    }
    for (let i = 0, { length } = status.missingEnv; i < length; i += 1) {
      const knob = status.missingEnv[i]!
      logger.error(
        `    fix: include ${knob.value} in ${knob.name} — ${knob.protects}`,
      )
    }
    logger.error('')
    logger.error('  Or run the installer that sets the env knobs:')
    logger.error('    node .vowen/scripts/setup/security/tools.mts')
    process.exitCode = 1
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks Homebrew supply-chain hardening',
  help: 'Usage: node .vowen/scripts/check/brew-supply-chain-is-hardened-at-commit.mts [--json]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
