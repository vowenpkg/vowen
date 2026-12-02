#!/usr/bin/env node
/**
 * @file Setup step — apply the iTerm2 clipboard and paste preferences from
 *   config.json, and open Full Disk Access settings when it is missing.
 *   Usage: node .vowen/scripts/setup/iterm2/run.mts.
 */

import { accessSync, constants, readFileSync } from 'node:fs'
import process from 'node:process'

import { defaultRunCommand } from '../ecosystems.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { getScriptLogger } from '../../process/script-output.mts'
import { runMain } from '../../process/main/run.mts'
import {
  FULL_DISK_ACCESS_PANE,
  FULL_DISK_ACCESS_PROBE,
  ITERM2_SPEC_PATH as SPEC_PATH,
} from '../../paths/setup/iterm2.mts'

import type { RunCommand } from '../ecosystems.mts'
import type { ScriptMeta } from '../../process/main/run.mts'

const logger = getScriptLogger()

export type Iterm2PreferenceType = 'bool' | 'int' | 'string'

export interface Iterm2Preference {
  readonly control: string
  readonly reason: string
  readonly type: Iterm2PreferenceType
  readonly value: boolean | number | string
}

export interface Iterm2Spec {
  readonly domain: string
  readonly preferences: ReadonlyMap<string, Iterm2Preference>
}

export interface Iterm2PreferenceOutcome {
  readonly applied: boolean
  readonly changed: boolean
  readonly key: string
  readonly observed: string
  readonly wanted: string
}

/**
 * The value `defaults read` returns for a preference: a bool reads back `1`
 * or `0`, never `true` or `false`.
 */
export function iterm2PreferenceLiteral(preference: Iterm2Preference): string {
  if (preference.type === 'bool') {
    return preference.value === true ? '1' : '0'
  }
  return String(preference.value)
}

export function iterm2DefaultsArguments(config: {
  domain: string
  key: string
  preference: Iterm2Preference
}): string[] {
  const { domain, key, preference } = {
    __proto__: null,
    ...config,
  } as typeof config
  const literal =
    preference.type === 'bool'
      ? preference.value === true
        ? 'true'
        : 'false'
      : String(preference.value)
  return ['write', domain, key, `-${preference.type}`, literal]
}

export function parseIterm2Spec(source: string): Iterm2Spec {
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch {
    throw new Error(
      `Invalid iTerm2 preference spec. Where: ${SPEC_PATH}. Saw unparseable JSON; wanted a JSON object. Fix the file's syntax.`,
    )
  }
  if (parsed === null || typeof parsed !== 'object') {
    throw new Error(
      `Invalid iTerm2 preference spec. Where: ${SPEC_PATH}. Saw a non-object; wanted a JSON object. Fix the file's shape.`,
    )
  }
  const record = parsed as Record<string, unknown>
  const domain = record['domain']
  if (typeof domain !== 'string' || domain.length === 0) {
    throw new Error(
      `Invalid iTerm2 preference spec. Where: ${SPEC_PATH} domain. Saw ${String(domain)}; wanted a non-empty defaults domain. Fix the domain field.`,
    )
  }
  const preferences = record['preferences']
  if (preferences === null || typeof preferences !== 'object') {
    throw new Error(
      `Invalid iTerm2 preference spec. Where: ${SPEC_PATH} preferences. Saw a non-object; wanted a map of preference keys. Fix the preferences field.`,
    )
  }
  const entries = Object.entries(preferences as Record<string, unknown>)
  const resolved = new Map<string, Iterm2Preference>()
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const { 0: key, 1: entry } = entries[i]!
    assertIterm2Preference(key, entry)
    resolved.set(key, entry)
  }
  return { domain, preferences: resolved }
}

export function assertIterm2Preference(
  key: string,
  entry: unknown,
): asserts entry is Iterm2Preference {
  if (entry === null || typeof entry !== 'object') {
    throw new Error(
      `Invalid iTerm2 preference. Where: ${SPEC_PATH} preferences.${key}. Saw a non-object; wanted { type, value }. Fix the entry.`,
    )
  }
  const record = entry as Record<string, unknown>
  const type = record['type']
  if (type !== 'bool' && type !== 'int' && type !== 'string') {
    throw new Error(
      `Invalid iTerm2 preference type. Where: ${SPEC_PATH} preferences.${key}.type. Saw ${String(type)}; wanted bool, int, or string. Fix the type field.`,
    )
  }
  const value = record['value']
  const wanted =
    type === 'bool' ? 'boolean' : type === 'int' ? 'number' : 'string'
  if (typeof value !== wanted) {
    throw new Error(
      `Invalid iTerm2 preference value. Where: ${SPEC_PATH} preferences.${key}.value. Saw ${typeof value}; wanted ${wanted} to match type ${type}. Fix the value field.`,
    )
  }
}

export function readIterm2Spec(): Iterm2Spec {
  return parseIterm2Spec(readFileSync(SPEC_PATH, 'utf8'))
}

/**
 * A running iTerm2 rewrites its plist on quit, so a write made now is lost.
 */
export async function isIterm2Running(
  options?: { runCommand?: RunCommand | undefined } | undefined,
): Promise<boolean> {
  const { runCommand = defaultRunCommand } = {
    __proto__: null,
    ...options,
  } as NonNullable<typeof options>
  const result = await runCommand('pgrep', ['-x', 'iTerm2'], { silent: true })
  return result.exitCode === 0 && result.stdout.trim().length > 0
}

export async function readIterm2Preference(config: {
  domain: string
  key: string
  runCommand: RunCommand
}): Promise<string> {
  const { domain, key, runCommand } = {
    __proto__: null,
    ...config,
  } as typeof config
  const read = await runCommand('defaults', ['read', domain, key], {
    silent: true,
  })
  return read.exitCode === 0 ? read.stdout.trim() : ''
}

/**
 * Reads before writing so a satisfied host spawns no writes, and reads back
 * after a write because an unrecognized key silently keeps its old value.
 */
export async function applyIterm2Preferences(config: {
  runCommand?: RunCommand | undefined
  spec: Iterm2Spec
}): Promise<Iterm2PreferenceOutcome[]> {
  const { runCommand = defaultRunCommand, spec } = {
    __proto__: null,
    ...config,
  } as typeof config
  const { domain } = spec
  const outcomes: Iterm2PreferenceOutcome[] = []
  const entries = [...spec.preferences]
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const { 0: key, 1: preference } = entries[i]!
    const wanted = iterm2PreferenceLiteral(preference)
    const current = await readIterm2Preference({ domain, key, runCommand })
    if (current === wanted) {
      outcomes.push({
        applied: true,
        changed: false,
        key,
        observed: current,
        wanted,
      })
      continue
    }
    await runCommand(
      'defaults',
      iterm2DefaultsArguments({ domain, key, preference }),
      { silent: true },
    )
    const observed = await readIterm2Preference({ domain, key, runCommand })
    outcomes.push({
      applied: observed === wanted,
      changed: true,
      key,
      observed,
      wanted,
    })
  }
  return outcomes
}

export function iterm2PreferencesAreSatisfied(
  outcomes: readonly Iterm2PreferenceOutcome[],
): boolean {
  return outcomes.every(outcome => outcome.applied)
}

/**
 * Probes a path gated by Full Disk Access but NOT an app-data container: a
 * container read raises the "access data from other apps" prompt.
 */
export function hasFullDiskAccess(): boolean {
  try {
    accessSync(FULL_DISK_ACCESS_PROBE, constants.R_OK)
    return true
  } catch {
    return false
  }
}

export async function reportFullDiskAccess(
  options?: { runCommand?: RunCommand | undefined } | undefined,
): Promise<void> {
  const { runCommand = defaultRunCommand } = {
    __proto__: null,
    ...options,
  } as NonNullable<typeof options>
  if (hasFullDiskAccess()) {
    return
  }
  logger.warn(
    'Full Disk Access is missing, so macOS keeps asking per folder. Opening the pane: add /Applications/iTerm.app, then quit and reopen iTerm2.',
  )
  await runCommand('open', [FULL_DISK_ACCESS_PANE], { silent: true })
}

export async function main(): Promise<number> {
  if (process.platform !== 'darwin') {
    logger.log(
      `iTerm2 preferences are macOS-only; nothing to do on ${process.platform}.`,
    )
    return 0
  }
  const spec = readIterm2Spec()
  const outcomes = await applyIterm2Preferences({ spec })
  const missed = outcomes.filter(outcome => !outcome.applied)
  for (let i = 0, { length } = missed; i < length; i += 1) {
    const outcome = missed[i]!
    logger.warn(
      `${outcome.key} reads ${outcome.observed || '(unset)'}; wanted ${outcome.wanted}.`,
    )
  }
  const changed = outcomes.filter(outcome => outcome.changed).length
  logger.success(
    `iTerm2 preferences: ${String(outcomes.length - missed.length)} of ${String(outcomes.length)} set, ${String(changed)} changed now.`,
  )
  if (changed > 0 && (await isIterm2Running())) {
    logger.warn(
      'iTerm2 is running and rewrites its preferences on quit, so these writes are not durable yet.',
    )
    logger.log('Quit iTerm2 fully, reopen it, and run this step again.')
  }
  await reportFullDiskAccess()
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'apply the vowen iTerm2 clipboard and paste preferences on macOS and diagnose Full Disk Access',
  help: `Usage: node .vowen/scripts/setup/iterm2.mts

Applies every preference in .vowen/scripts/setup/iterm2/config.json through
\`defaults write\`, then reads each back to confirm iTerm2 recognized the key.

Says nothing about Full Disk Access when it is already granted. When it is
missing, opens the System Settings pane. The probe reads a Full-Disk-Access
path that is not an app-data container, so it never raises a macOS prompt.

A running iTerm2 rewrites its preferences on quit. Quit it fully and re-run to
make the writes durable.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
