#!/usr/bin/env node
/**
 * @file `check --all` gate: the `env` block in `.claude/settings.json` carries
 *   every VOWEN_ENV knob, at its canonical value.
 *   VOWEN_ENV (`.github/actions/vowen/setup/vowen-env.json`) is the vowen's one
 *   no-phone-home list. It already reaches two surfaces by derivation: the
 *   shell-rc bridge writes `export NAME='value'` lines, and the CI workflow env
 *   writes `NAME=value` lines. A Claude Code session is the third, and it is
 *   the one that cannot derive - `settings.json` is static JSON the client
 *   reads, so the values sit there literally and drift the moment a knob is
 *   added to the list.
 *   That surface matters more than the other two. The `env` block applies to
 *   the session AND to every tool it spawns, so a missing knob here is a
 *   package manager, a language toolchain, or an SDK phoning home from inside
 *   an agent's own tool call, on a machine whose shell-rc was never set up.
 *   Reports every mismatch in one pass rather than the first: a knob added to
 *   VOWEN_ENV usually needs the same edit for its siblings, and one run should
 *   name them all.
 */

import { getScriptLogger } from '../../process/script-output.mts'
import process from 'node:process'

import { readFileSync } from 'node:fs'

import { debugNs } from '../debug.mts'

import { VOWEN_ENV } from '../../../../packages/ai/catalog/hooks/vowen/_shared/vowen/env.mts'
import { REPO_ROOT } from '../../paths.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'

import type { ScriptMeta } from '../../process/main/run.mts'
import { sharedClaudeSettingsJsonPath } from '../../paths/util.mts'

const logger = getScriptLogger()

/**
 * One knob the settings file gets wrong. `actual` is undefined when the block
 * omits the knob entirely, which reads differently in the report than a wrong
 * value does.
 */
export interface SettingsEnvViolation {
  name: string
  expected: string
  actual: string | undefined
}

/**
 * Every VOWEN_ENV knob the `env` block gets wrong, in VOWEN_ENV order.
 *
 * Pure over the parsed settings object so the test drives it without a file.
 * An `env` block carrying EXTRA keys is fine: a member may set something the
 * vowen does not manage, and this gate owns only the knobs VOWEN_ENV names.
 */
export function findSettingsEnvViolations(
  settings: unknown,
): SettingsEnvViolation[] {
  const env =
    settings !== null && typeof settings === 'object'
      ? ((settings as Record<string, unknown>)['env'] as
          | Record<string, unknown>
          | undefined)
      : undefined
  const violations: SettingsEnvViolation[] = []
  for (let i = 0, { length } = VOWEN_ENV; i < length; i += 1) {
    const knob = VOWEN_ENV[i]!
    const raw = env?.[knob.name]
    const actual = typeof raw === 'string' ? raw : undefined
    if (actual !== knob.value) {
      violations.push({ name: knob.name, expected: knob.value, actual })
    }
  }
  return violations
}

export async function main(): Promise<void> {
  const settingsPath = sharedClaudeSettingsJsonPath(REPO_ROOT)
  let settings: unknown
  try {
    settings = JSON.parse(readFileSync(settingsPath, 'utf8'))
  } catch {
    // A repo with no Claude settings has no session to harden; the onboarding
    // sync writes the file.
    debugNs('vowen:check', 'No .claude/settings.json; nothing to check')
    return
  }
  const violations = findSettingsEnvViolations(settings)
  if (violations.length === 0) {
    debugNs(
      'vowen:check',
      `.claude/settings.json env carries all ${VOWEN_ENV.length} VOWEN_ENV knobs`,
    )
    return
  }
  logger.fail('.claude/settings.json env drifts from VOWEN_ENV')
  logger.group()
  for (let i = 0, { length } = violations; i < length; i += 1) {
    const v = violations[i]!
    logger.log(
      `${v.name}: wanted "${v.expected}", saw ${v.actual === undefined ? 'nothing' : `"${v.actual}"`}`,
    )
  }
  logger.groupEnd()
  logger.log(
    'Fix: add the knob to the `env` block in template/base/universal/.claude/settings.json, then sync.',
  )
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    "checks .claude/settings.json's env block carries every VOWEN_ENV no-phone-home knob",
  help: 'Usage: node .vowen/scripts/check/agent/settings-env-matches-vowen-env.mts',
  json: 'result',
}

// Entrypoint-guarded so the test can import the predicate without the file read.
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
