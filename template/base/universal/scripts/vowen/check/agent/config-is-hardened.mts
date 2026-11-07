// Keel check — the global Claude config (`~/.claude.json`) stays hardened.
//
// `scripts/vowen/setup/claude/run.mts` sets the keel's hardened global-only
// keys (currently `copyOnSelect: false`, which stops the TUI's OSC-52
// clipboard escape + the iTerm2 "terminal attempted to access the clipboard"
// banner). Those keys live in the user's `~/.claude.json` (a global-only config
// the client reads via getGlobalConfig — they can't be cascaded as a repo
// file), so without a gate they silently drift back the moment the client
// rewrites the config or the user toggles the setting in-app. This check is the
// continuous-enforcement half: it fails `check --all` when a hardened key has
// drifted from its required value, pointing at the one-line setup re-run.
//
// Absent `~/.claude.json` is tolerated (fresh machine / CI without a global
// config) — there's nothing to drift, and the setup step writes it when the
// client first creates it.
//
// Usage: node scripts/vowen/check/agent/config-is-hardened.mts [--quiet]

import { existsSync, readFileSync } from 'node:fs'
import process from 'node:process'

import { errorMessage } from '@fleet/lib-stable/errors/message'
import { debugNs } from '@fleet/lib-stable/debug/output'
import { getScriptLogger } from '../../process/script-output.mts'
import { runMain } from '../../process/main/run.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import type { ScriptMeta } from '../../process/main/run.mts'

import {
  globalConfigPath,
  HARDENED_GLOBAL_CONFIG,
  HARDENED_USER_SETTINGS,
  userSettingsPath,
} from '../../setup/claude/run.mts'

const logger = getScriptLogger()

export interface HardeningViolation {
  key: string
  expected: unknown
  actual: unknown
}

// The hardened keys whose value drifted from the keel's requirement. Empty =
// hardened. Pure — the test drives it directly.
export function hardeningViolations(
  config: Record<string, unknown>,
): HardeningViolation[] {
  const out: HardeningViolation[] = []
  const keys = Object.keys(HARDENED_GLOBAL_CONFIG)
  for (let i = 0, { length } = keys; i < length; i += 1) {
    const key = keys[i]!
    const expected = HARDENED_GLOBAL_CONFIG[key]
    if (config[key] !== expected) {
      out.push({ key, expected, actual: config[key] })
    }
  }
  return out
}

/**
 * The hardened USER-settings keys that drifted, as dotted paths.
 *
 * Separate from the global config because it is a separate file:
 * `~/.claude.json` holds client state, `~/.claude/settings.json` holds the
 * user's own settings, and `attribution.sessionUrl` lives in the second.
 */
export function userSettingsViolations(
  settings: Record<string, unknown>,
): HardeningViolation[] {
  const out: HardeningViolation[] = []
  const keys = Object.keys(HARDENED_USER_SETTINGS)
  for (let i = 0, { length } = keys; i < length; i += 1) {
    const key = keys[i]!
    const expected = HARDENED_USER_SETTINGS[key]
    let cursor: unknown = settings
    const segments = key.split('.')
    for (let j = 0; j < segments.length && cursor !== undefined; j += 1) {
      cursor =
        cursor !== null && typeof cursor === 'object'
          ? (cursor as Record<string, unknown>)[segments[j]!]
          : undefined
    }
    if (cursor !== expected) {
      out.push({ key, expected, actual: cursor })
    }
  }
  return out
}

/**
 * Verify `~/.claude/settings.json`. Absent is tolerated for the same reason the
 * global config's absence is: the client writes it on first run.
 */
function checkUserSettings(quiet: boolean): void {
  const settingsPath = userSettingsPath()
  if (!existsSync(settingsPath)) {
    if (!quiet) {
      logger.log(
        '~/.claude/settings.json absent — nothing to harden; check skipped.',
      )
    }
    return
  }
  let settings: Record<string, unknown>
  try {
    settings = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<
      string,
      unknown
    >
  } catch (error) {
    logger.error(
      `~/.claude/settings.json is not valid JSON (${errorMessage(error)}); cannot verify hardening. Fix the file, then re-run.`,
    )
    process.exitCode = 1
    return
  }
  const violations = userSettingsViolations(settings)
  if (violations.length === 0) {
    if (!quiet) {
      debugNs(
        'keel:check',
        'User Claude settings are hardened (attribution.sessionUrl: false).',
      )
    }
    return
  }
  logger.error(
    `User Claude settings have drifted from the keel hardening (${violations.length}):`,
  )
  for (const v of violations) {
    logger.error(
      `  ${v.key}: is ${JSON.stringify(v.actual)}, must be ${JSON.stringify(v.expected)}`,
    )
  }
  logger.error(
    'Re-run `node scripts/vowen/setup/claude/run.mts` to re-apply. (attribution.sessionUrl off stops the Claude-Session trailer putting a session permalink on a public commit.)',
  )
  process.exitCode = 1
}

export function main(): void {
  const quiet = process.argv.includes('--quiet')
  checkUserSettings(quiet)
  const configPath = globalConfigPath()
  if (!existsSync(configPath)) {
    if (!quiet) {
      logger.log('~/.claude.json absent — nothing to harden; check skipped.')
    }
    return
  }
  let config: Record<string, unknown>
  try {
    config = JSON.parse(readFileSync(configPath, 'utf8')) as Record<
      string,
      unknown
    >
  } catch (error) {
    logger.error(
      `~/.claude.json is not valid JSON (${errorMessage(error)}); cannot verify hardening. Fix the file, then re-run.`,
    )
    process.exitCode = 1
    return
  }
  const violations = hardeningViolations(config)
  if (violations.length > 0) {
    logger.error(
      `Global Claude config has drifted from the keel hardening (${violations.length}):`,
    )
    for (const v of violations) {
      logger.error(
        `  ${v.key}: is ${JSON.stringify(v.actual)}, must be ${JSON.stringify(v.expected)}`,
      )
    }
    logger.error(
      'Re-run `node scripts/vowen/setup/claude/run.mts` to re-apply. (copyOnSelect: true lets a TUI mouse selection reach the system clipboard over OSC-52.)',
    )
    process.exitCode = 1
    return
  }
  if (!quiet) {
    debugNs(
      'keel:check',
      'Global Claude config is hardened (copyOnSelect: false).',
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks local Claude configuration hardening',
  help: 'Usage: node scripts/vowen/check/agent/config-is-hardened.mts [--json]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
