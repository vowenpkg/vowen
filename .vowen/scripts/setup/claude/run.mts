#!/usr/bin/env node
/**
 * @file Setup step — harden the global Claude Code config (`~/.claude.json`).
 *   Run as part of `pnpm setup-all` (and standalone:
 *   `node .vowen/scripts/setup/claude.mts`).
 *   Sets the global-only config keys the vowen wants hardened. Currently:
 *   copyOnSelect: true
 *   The TUI runs in mouse-reporting mode, so it owns the drag and a plain
 *   selection never reaches the terminal. copyOnSelect on makes the TUI copy
 *   that selection out over OSC-52, which `setup/iterm2.mts` already enables
 *   with AllowClipboardAccess. It is a global-only key (read via the client's
 *   getGlobalConfig — a project-scoped or settings.json value is ignored), so
 *   it can't be synced as a repo file; this setup step is how the vowen
 *   applies it on every machine, and `check/agent/config-is-hardened.mts`
 *   keeps it from drifting back.
 *   Idempotent: a no-op when the keys are already correct. Backs the file up
 *   once before the first write, preserves every other key, and re-reads to
 *   confirm. Absent `~/.claude.json`, fresh install, is not an error — the
 *   client writes its own on first run; this step skips and the check tolerates
 *   absence.
 */

import { runMain } from '../../process/main/run.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import process from 'node:process'

import { errorMessage } from '../../errors/message.mts'
import { getScriptLogger as getDefaultLogger } from '../../process/script-output.mts'

import { CLAUDE_ACCOUNT_CONFIG, CLAUDE_USER_SETTINGS } from '../../paths.mts'
import { CLAUDE_SPEC_PATH } from '../../paths/setup/claude.mts'

const logger = getDefaultLogger()

export interface ClaudeHardenedEntry {
  readonly reason: string
  readonly value: unknown
}

/**
 * Flattens a `{ key: { value, reason } }` section to the `{ key: value }` map
 * the appliers and the paired check compare against.
 */
export function claudeHardenedValues(
  section: unknown,
  sectionName: string,
): Readonly<Record<string, unknown>> {
  if (section === null || typeof section !== 'object') {
    throw new Error(
      `Invalid Claude hardening spec. Where: ${CLAUDE_SPEC_PATH} ${sectionName}. Saw a non-object; wanted a map of keys. Fix the ${sectionName} field.`,
    )
  }
  const entries = Object.entries(section as { [key: string]: unknown })
  const values: { [key: string]: unknown } = {}
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const { 0: key, 1: entry } = entries[i]!
    if (entry === null || typeof entry !== 'object') {
      throw new Error(
        `Invalid Claude hardening entry. Where: ${CLAUDE_SPEC_PATH} ${sectionName}.${key}. Saw a non-object; wanted { value, reason }. Fix the entry.`,
      )
    }
    const record = entry as { [key: string]: unknown }
    if (!Object.hasOwn(record, 'value')) {
      throw new Error(
        `Invalid Claude hardening entry. Where: ${CLAUDE_SPEC_PATH} ${sectionName}.${key}. Saw no value; wanted a value field. Fix the entry.`,
      )
    }
    values[key] = record['value']
  }
  return values
}

export function readClaudeHardeningSpec(): {
  globalConfig: Readonly<Record<string, unknown>>
  userSettings: Readonly<Record<string, unknown>>
} {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(CLAUDE_SPEC_PATH, 'utf8'))
  } catch {
    throw new Error(
      `Invalid Claude hardening spec. Where: ${CLAUDE_SPEC_PATH}. Saw unparseable JSON; wanted a JSON object. Fix the file's syntax.`,
    )
  }
  if (parsed === null || typeof parsed !== 'object') {
    throw new Error(
      `Invalid Claude hardening spec. Where: ${CLAUDE_SPEC_PATH}. Saw a non-object; wanted a JSON object. Fix the file's shape.`,
    )
  }
  const record = parsed as { [key: string]: unknown }
  return {
    globalConfig: claudeHardenedValues(record['globalConfig'], 'globalConfig'),
    userSettings: claudeHardenedValues(record['userSettings'], 'userSettings'),
  }
}

const HARDENING_SPEC = readClaudeHardeningSpec()

export const HARDENED_GLOBAL_CONFIG: Readonly<Record<string, unknown>> =
  HARDENING_SPEC.globalConfig

export const HARDENED_USER_SETTINGS: Readonly<Record<string, unknown>> =
  HARDENING_SPEC.userSettings

/**
 * The hardened user-settings keys and values, for a log line.
 */
export function hardenedUserSettingsSummary(): string {
  return Object.entries(HARDENED_USER_SETTINGS)
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
    .join(', ')
}

/**
 * The hardened global-config keys and values, for a log line.
 */
export function hardenedGlobalConfigSummary(): string {
  return Object.entries(HARDENED_GLOBAL_CONFIG)
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
    .join(', ')
}

export function globalConfigPath(): string {
  return CLAUDE_ACCOUNT_CONFIG
}

export function userSettingsPath(): string {
  return CLAUDE_USER_SETTINGS
}

/**
 * Apply the hardened user-settings keys to a parsed settings object, creating
 * the intermediate objects a dotted path needs. Returns the dotted keys it
 * changed (empty = already hardened).
 *
 * Merges rather than replaces: this file is the user's own, and every key the
 * vowen does not name is left exactly as it was.
 */
export function applyUserSettingsHardening(
  settings: Record<string, unknown>,
): string[] {
  const changed: string[] = []
  const dotted = Object.keys(HARDENED_USER_SETTINGS)
  for (let i = 0, { length } = dotted; i < length; i += 1) {
    const key = dotted[i]!
    const want = HARDENED_USER_SETTINGS[key]
    const segments = key.split('.')
    let cursor = settings
    for (let j = 0; j < segments.length - 1; j += 1) {
      const segment = segments[j]!
      const next = cursor[segment]
      // A non-object sitting where the path continues cannot be descended
      // into; replacing it is the only way to set the leaf, and the vowen
      // named this path so the replacement is the intended edit.
      if (!next || typeof next !== 'object' || Array.isArray(next)) {
        cursor[segment] = {}
      }
      cursor = cursor[segment] as Record<string, unknown>
    }
    const leaf = segments[segments.length - 1]!
    if (cursor[leaf] !== want) {
      cursor[leaf] = want
      changed.push(key)
    }
  }
  return changed
}

// Apply the hardened keys to a parsed config object. Returns the keys it
// changed (empty = already hardened). Pure — the test drives it directly.
export function applyHardening(config: Record<string, unknown>): string[] {
  const changed: string[] = []
  const keys = Object.keys(HARDENED_GLOBAL_CONFIG)
  for (let i = 0, { length } = keys; i < length; i += 1) {
    const key = keys[i]!
    const want = HARDENED_GLOBAL_CONFIG[key]
    if (config[key] !== want) {
      config[key] = want
      changed.push(key)
    }
  }
  return changed
}

/**
 * Harden `~/.claude/settings.json`. Absent is not an error: the client writes
 * the file on first run, and the paired check tolerates absence the same way.
 */
function hardenUserSettings(): void {
  const settingsPath = userSettingsPath()
  if (!existsSync(settingsPath)) {
    logger.log(
      '~/.claude/settings.json absent — the client writes it on first run; skipping.',
    )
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
      `~/.claude/settings.json is not valid JSON (${errorMessage(error)}); not touching it. Fix the file, then re-run.`,
    )
    process.exitCode = 1
    return
  }
  const changed = applyUserSettingsHardening(settings)
  if (changed.length === 0) {
    logger.success(
      `User Claude settings already hardened (${hardenedUserSettingsSummary()}).`,
    )
    return
  }
  copyFileSync(settingsPath, `${settingsPath}.bak-vowen-hardening`)
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, 'utf8')
  logger.success(
    `Hardened user Claude settings: set ${changed.join(', ')}. Backup at ~/.claude/settings.json.bak-vowen-hardening.`,
  )
}

export function main(): void {
  hardenUserSettings()
  const configPath = globalConfigPath()
  if (!existsSync(configPath)) {
    logger.log(
      `~/.claude.json absent — the client writes it on first run; skipping (the check tolerates absence).`,
    )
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
      `~/.claude.json is not valid JSON (${errorMessage(error)}); not touching it. Fix the file, then re-run.`,
    )
    process.exitCode = 1
    return
  }
  const changed = applyHardening(config)
  if (changed.length === 0) {
    logger.success(
      `Global Claude config already hardened (${hardenedGlobalConfigSummary()}).`,
    )
    return
  }
  // Back up once before the first write so a bad edit is recoverable.
  copyFileSync(configPath, `${configPath}.bak-vowen-hardening`)
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8')
  logger.success(
    `Hardened global Claude config: set ${changed.join(', ')}. Backup at ~/.claude.json.bak-vowen-hardening. Restart Claude Code for it to take effect.`,
  )
}

const SCRIPT_META = {
  describe: 'configures Claude desktop settings',
  help: 'Usage: node .vowen/scripts/setup/claude.mts [options]',
  json: 'result' as const,
}
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
