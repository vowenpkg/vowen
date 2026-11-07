#!/usr/bin/env node
/**
 * @file Flip `~/.claude/settings.json` between the two mutually exclusive auth
 *   routes Claude Code can run on: the keel BALANCER route and the operator's
 *   claude.ai LOGIN with its organization connectors. Claude Code reads
 *   settings.json at startup and gates connectors there, BEFORE any
 *   SessionStart hook runs, and applies the settings `env` block OVER the
 *   shell, so the settings file is the only lever that moves connectors; the
 *   change takes effect on the NEXT launch. The two routes cannot coexist:
 *   connectors need the login with no competing auth source, and the balancer
 *   IS one (a base URL pointed at the proxy plus an `apiKeyHelper` that feeds a
 *   key). So `connectors` strips both AND sets `AI_BALANCER_ENABLED=0` so the
 *   SessionStart hooks stop re-writing the base URL every launch; `balancer`
 *   reverses it and sets `AI_BALANCER_ENABLED=1`. Every mutation copies
 *   settings.json to a sibling `.vowen.bak` first, and `balancer` restores ONLY
 *   the balancer keys from it, merging them so a login-time edit is never paved
 *   over. Usage: node scripts/vowen/ai/balancer/auth.mts
 *   <connectors|balancer|status>
 */

import { getScriptArgs } from '../../process/script-output.mts'
import {
  copyFileSync,
  existsSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import process from 'node:process'

import { envAsBoolean } from '@fleet/lib-stable/env/boolean'
import { getScriptLogger } from '../../process/script-output.mts'

import { claudeSettingsPath } from '../claude-model.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'

import type { ScriptMeta } from '../../process/main/run.mts'
import { managedModelValues, tiersFor } from '../model-fallback-tiers.mts'
import {
  cleanClaudeRouting,
  isBalancerHelper,
  isBalancerUrl,
} from './launch-settings.mts'

const logger = getScriptLogger()

/**
 * The two auth routes a session can run on. `balancer` is the keel offload
 * route; `connectors` is the plain claude.ai login that loads the
 * organization's connectors.
 */
export const AUTH_ROUTE_BALANCER = 'balancer'
export const AUTH_ROUTE_CONNECTORS = 'connectors'
export type AuthRoute =
  | typeof AUTH_ROUTE_BALANCER
  | typeof AUTH_ROUTE_CONNECTORS

/**
 * The `env` keys the balancer route writes into settings.json: the base-URL
 * rewrite, its custom headers, and the primary-provider marker. Every one is an
 * auth source or routing hint Claude Code honors over the claude.ai login.
 */
export const BALANCER_ENV_KEYS: readonly string[] = [
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_CUSTOM_HEADERS',
  'AI_BALANCER_PRIMARY_PROVIDER',
]

/**
 * The opt-in switch the balancer route reads. `connectors` sets it to `0` and
 * `balancer` to `1`, so the SessionStart hooks route only when it is truthy.
 * Claude Code applies the settings `env` block to the hooks it spawns, so the
 * value reaches them.
 */
export const AI_BALANCER_ENABLED_KEY = 'AI_BALANCER_ENABLED'
export const AI_BALANCER_ENABLED_ON = '1'
export const AI_BALANCER_ENABLED_OFF = '0'

/**
 * The model-alias keys model-fallback manages: `ANTHROPIC_DEFAULT_<TIER>_MODEL`
 * with its `_NAME`/`_DESCRIPTION` siblings, plus the subagent tier. Matched by
 * the client's own naming convention rather than a hard-coded list, so a tier
 * added to model-fallback needs no edit here.
 */
const MANAGED_ALIAS_KEY_RE =
  /^(?:ANTHROPIC_DEFAULT_[A-Z]+_MODEL(?:_DESCRIPTION|_NAME)?|CLAUDE_CODE_SUBAGENT_MODEL)$/

/**
 * Whether `key` is a model-fallback-managed alias, so `connectors` strips it:
 * an alias names an offload-only model, and leaving one under the claude.ai
 * login makes every request 400 on a model Anthropic has never heard of.
 */
export function isManagedAliasKey(key: string): boolean {
  return MANAGED_ALIAS_KEY_RE.test(key)
}

/**
 * Whether a plain object holds a value at `key`.
 */
function hasOwn(object: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key)
}

/**
 * The auth route the settings document currently reflects. An explicit
 * `AI_BALANCER_ENABLED` wins; absent it, an `apiKeyHelper` or the balancer base
 * URL reads as the balancer route, otherwise connectors.
 */
export function currentAuth(settings: Record<string, unknown>): AuthRoute {
  const env = settings['env']
  const envObject =
    env !== null && typeof env === 'object' && !Array.isArray(env)
      ? (env as Record<string, unknown>)
      : undefined
  const flag = envObject?.[AI_BALANCER_ENABLED_KEY]
  if (typeof flag === 'string') {
    return envAsBoolean(flag) ? AUTH_ROUTE_BALANCER : AUTH_ROUTE_CONNECTORS
  }
  if (isBalancerHelper(settings['apiKeyHelper'])) {
    return AUTH_ROUTE_BALANCER
  }
  if (
    envObject !== undefined &&
    isBalancerUrl(envObject['ANTHROPIC_BASE_URL'])
  ) {
    return AUTH_ROUTE_BALANCER
  }
  return AUTH_ROUTE_CONNECTORS
}

/**
 * A copy of `settings` with every balancer trace removed: the top-level
 * `apiKeyHelper`, the balancer `env` keys, and the managed model aliases. The
 * operator's own `env` entries are left untouched. Returns the new document and
 * the names removed, so the caller can report what changed.
 */
export function stripBalancerFromSettings(settings: Record<string, unknown>): {
  next: Record<string, unknown>
  removed: string[]
} {
  const next = cleanClaudeRouting(settings, {
    managedModels: managedModelValues(tiersFor()),
  })
  const removed: string[] = []
  if (hasOwn(settings, 'apiKeyHelper') && !hasOwn(next, 'apiKeyHelper')) {
    removed.push('apiKeyHelper')
  }
  const env = settings['env']
  if (env !== null && typeof env === 'object' && !Array.isArray(env)) {
    const nextEnv = next['env'] as Record<string, unknown>
    const keys = Object.keys(env)
    for (let i = 0, { length } = keys; i < length; i += 1) {
      const key = keys[i]!
      if (!(key in nextEnv)) {
        removed.push(`env.${key}`)
      }
    }
  }
  return { next, removed }
}

/**
 * The balancer-only slice of a settings document: the `apiKeyHelper` and the
 * balancer `env` keys, nothing else. Pulled from the `.vowen.bak` reference so
 * `balancer` can restore just these onto the live settings.
 */
export interface BalancerConfig {
  readonly apiKeyHelper: unknown
  readonly env: Record<string, unknown>
}

/**
 * Pick the balancer keys out of a settings document. The reference file is a
 * FULL backup; this reads only the parts the balancer owns, so a restore leaves
 * every other key the operator holds alone.
 */
export function extractBalancerConfig(
  settings: Record<string, unknown>,
): BalancerConfig {
  const env: Record<string, unknown> = { __proto__: null }
  const sourceEnv = settings['env']
  if (
    sourceEnv !== null &&
    typeof sourceEnv === 'object' &&
    !Array.isArray(sourceEnv)
  ) {
    const source = sourceEnv as Record<string, unknown>
    const keys = Object.keys(source)
    for (let i = 0, { length } = keys; i < length; i += 1) {
      const key = keys[i]!
      if (BALANCER_ENV_KEYS.includes(key) || isManagedAliasKey(key)) {
        env[key] = source[key]
      }
    }
  }
  return {
    apiKeyHelper: hasOwn(settings, 'apiKeyHelper')
      ? settings['apiKeyHelper']
      : undefined,
    env,
  }
}

/**
 * Merge a balancer slice onto a live settings document: set the `apiKeyHelper`
 * and overlay the balancer `env` keys onto the operator's own `env`, leaving
 * every other key as it is. Returns the new document and the names added.
 */
export function mergeBalancerConfig(
  settings: Record<string, unknown>,
  config: BalancerConfig,
): { next: Record<string, unknown>; added: string[] } {
  const next: Record<string, unknown> = { __proto__: null, ...settings }
  const added: string[] = []
  if (config.apiKeyHelper !== undefined) {
    next['apiKeyHelper'] = config.apiKeyHelper
    added.push('apiKeyHelper')
  }
  const currentEnv = next['env']
  const nextEnv: Record<string, unknown> =
    currentEnv !== null &&
    typeof currentEnv === 'object' &&
    !Array.isArray(currentEnv)
      ? { __proto__: null, ...(currentEnv as Record<string, unknown>) }
      : { __proto__: null }
  const keys = Object.keys(config.env)
  for (let i = 0, { length } = keys; i < length; i += 1) {
    const key = keys[i]!
    nextEnv[key] = config.env[key]
    added.push(`env.${key}`)
  }
  if (keys.length > 0 || (currentEnv !== undefined && currentEnv !== null)) {
    next['env'] = nextEnv
  }
  return { next, added }
}

/**
 * A copy of `settings` whose `env` block sets `AI_BALANCER_ENABLED=0`, so the
 * SessionStart hooks stand down. Creates the `env` block when absent.
 */
export function withBalancerDisabled(
  settings: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { __proto__: null, ...settings }
  const env = next['env']
  const nextEnv: Record<string, unknown> =
    env !== null && typeof env === 'object' && !Array.isArray(env)
      ? { __proto__: null, ...(env as Record<string, unknown>) }
      : { __proto__: null }
  nextEnv[AI_BALANCER_ENABLED_KEY] = AI_BALANCER_ENABLED_OFF
  next['env'] = nextEnv
  return next
}

/**
 * A copy of `settings` whose `env` block sets `AI_BALANCER_ENABLED=1`, so the
 * SessionStart hooks route again. Creates the `env` block when absent.
 */
export function withBalancerEnabled(
  settings: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { __proto__: null, ...settings }
  const env = next['env']
  const nextEnv: Record<string, unknown> =
    env !== null && typeof env === 'object' && !Array.isArray(env)
      ? { __proto__: null, ...(env as Record<string, unknown>) }
      : { __proto__: null }
  nextEnv[AI_BALANCER_ENABLED_KEY] = AI_BALANCER_ENABLED_ON
  next['env'] = nextEnv
  return next
}

/**
 * The backup sibling for a settings path.
 */
export function backupPath(settingsPath: string): string {
  return `${settingsPath}.vowen.bak`
}

/**
 * Read and parse the settings document, or undefined when nothing readable is
 * there.
 */
export function readSettings(
  settingsPath: string,
): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(settingsPath, 'utf8'))
    if (
      parsed !== null &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed)
    ) {
      return parsed as Record<string, unknown>
    }
    return undefined
  } catch {
    return undefined
  }
}

/**
 * Write a settings object atomically: a scratch sibling renamed into place, so
 * a crash or a concurrent reader never sees a half-written settings file. Two-
 * space indent matches model-fallback's own writes to the same file.
 */
export function writeSettings(
  settingsPath: string,
  settings: Record<string, unknown>,
): void {
  const scratch = `${settingsPath}.${process.pid}.tmp`
  writeFileSync(scratch, `${JSON.stringify(settings, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  })
  renameSync(scratch, settingsPath)
}

/**
 * Copy the current settings.json to its `.vowen.bak` sibling, byte for byte, so
 * the pre-change document is recoverable. Answers whether the backup was made.
 */
export function writeBackup(settingsPath: string): boolean {
  try {
    copyFileSync(settingsPath, backupPath(settingsPath))
    return true
  } catch {
    return false
  }
}

/**
 * The report a route switch returns: the route landed on, whether it changed,
 * and a human line naming what changed.
 */
export interface AuthResult {
  readonly route: AuthRoute
  readonly changed: boolean
  readonly lines: readonly string[]
}

/**
 * Switch settings.json to the claude.ai login. Backs up first, then strips
 * every balancer trace. A no-op when already there.
 */
export function switchToConnectors(
  options?: { readonly settingsPath?: string | undefined } | undefined,
): AuthResult {
  const { settingsPath = claudeSettingsPath() } = {
    __proto__: null,
    ...options,
  } as { settingsPath?: string | undefined }
  const settings = readSettings(settingsPath)
  if (settings === undefined) {
    return {
      changed: false,
      lines: [
        'No readable ~/.claude/settings.json.',
        `  Where: ${settingsPath}.`,
        '  Saw:   no settings document to edit.',
        '  Fix:   start Claude Code once so it writes its settings, then retry.',
      ],
      route: AUTH_ROUTE_CONNECTORS,
    }
  }
  const env = settings['env']
  const hasDisableSwitch =
    env !== null &&
    typeof env === 'object' &&
    !Array.isArray(env) &&
    (env as Record<string, unknown>)[AI_BALANCER_ENABLED_KEY] ===
      AI_BALANCER_ENABLED_OFF
  const alreadyConnectors = currentAuth(settings) === AUTH_ROUTE_CONNECTORS
  const { next, removed } = stripBalancerFromSettings(settings)
  if (alreadyConnectors && hasDisableSwitch && removed.length === 0) {
    return {
      changed: false,
      lines: [
        'Already on the claude.ai login; connectors load on the next launch.',
      ],
      route: AUTH_ROUTE_CONNECTORS,
    }
  }
  // Back up only when leaving the balancer route: backing up a connectors
  // document would overwrite the balancer reference the restore reads.
  if (!alreadyConnectors) {
    writeBackup(settingsPath)
  }
  // Strip the persistent keys, THEN set AI_BALANCER_ENABLED=0 so the
  // SessionStart hooks do not re-write the base URL into the session env file.
  writeSettings(settingsPath, withBalancerDisabled(next))
  return {
    changed: true,
    lines: [
      `Switched to the claude.ai login: removed ${String(removed.length)} balancer key(s), set AI_BALANCER_ENABLED=0.`,
      `  Backup: ${backupPath(settingsPath)}.`,
      '  Restart Claude Code (QUIT the app fully, not a new tab) to load your connectors.',
      '  Reverse: node scripts/vowen/ai/balancer/auth.mts balancer.',
    ],
    route: AUTH_ROUTE_CONNECTORS,
  }
}

/**
 * Switch settings.json back to the balancer route. Reads the `.vowen.bak`
 * reference and MERGES only its balancer keys onto the live settings, so a
 * change the operator made while on the login survives. With no usable backup,
 * seeds the `apiKeyHelper` so the SessionStart hooks re-wire the rest.
 */
export function switchToBalancer(
  options?: { readonly settingsPath?: string | undefined } | undefined,
): AuthResult {
  const { settingsPath = claudeSettingsPath() } = {
    __proto__: null,
    ...options,
  } as { settingsPath?: string | undefined }
  const settings = readSettings(settingsPath)
  if (settings !== undefined && currentAuth(settings) === AUTH_ROUTE_BALANCER) {
    return {
      changed: false,
      lines: [
        'Already on the balancer route; connectors stay off while it is.',
      ],
      route: AUTH_ROUTE_BALANCER,
    }
  }
  const bak = backupPath(settingsPath)
  const reference = existsSync(bak) ? readSettings(bak) : undefined
  const base = settings ?? {}
  // The backup is a full document; take only the balancer slice from it. With
  // no usable reference there is nothing to restore and nothing to seed: the
  // route carries no persistent key, so setting the flag below is enough and
  // the SessionStart hooks wire the base URL and the key into the session.
  const config: BalancerConfig =
    reference !== undefined && currentAuth(reference) === AUTH_ROUTE_BALANCER
      ? extractBalancerConfig(reference)
      : { apiKeyHelper: undefined, env: { __proto__: null } }
  if (settings !== undefined) {
    writeBackup(settingsPath)
  }
  const { next } = mergeBalancerConfig(base, config)
  // The connectors document carried AI_BALANCER_ENABLED=0; set it to 1 so the
  // SessionStart hooks route again.
  writeSettings(settingsPath, withBalancerEnabled(next))
  const restoredFromBackup =
    reference !== undefined && currentAuth(reference) === AUTH_ROUTE_BALANCER
  return {
    changed: true,
    lines: [
      restoredFromBackup
        ? 'Restored the balancer keys from the backup, merged onto your settings.'
        : 'Enabled the balancer flag (no backup to restore from).',
      '  Restart Claude Code (close every session); the SessionStart hooks wire the base URL, the key and the aliases.',
    ],
    route: AUTH_ROUTE_BALANCER,
  }
}

/**
 * Report the auth route settings.json currently reflects, without changing it.
 */
export function reportStatus(
  options?: { readonly settingsPath?: string | undefined } | undefined,
): AuthResult {
  const { settingsPath = claudeSettingsPath() } = {
    __proto__: null,
    ...options,
  } as { settingsPath?: string | undefined }
  const settings = readSettings(settingsPath)
  if (settings === undefined) {
    return {
      changed: false,
      lines: [`No readable ~/.claude/settings.json at ${settingsPath}.`],
      route: AUTH_ROUTE_CONNECTORS,
    }
  }
  const route = currentAuth(settings)
  const bak = existsSync(backupPath(settingsPath)) ? ' (backup present)' : ''
  return {
    changed: false,
    lines: [
      route === AUTH_ROUTE_BALANCER
        ? `On the balancer route: connectors are off while it is${bak}.`
        : `On the claude.ai login: connectors load on launch${bak}.`,
    ],
    route,
  }
}

export async function main(): Promise<number> {
  const argv = getScriptArgs()
  const command = argv[0]
  let result: AuthResult
  if (command === AUTH_ROUTE_CONNECTORS) {
    result = switchToConnectors()
  } else if (command === AUTH_ROUTE_BALANCER) {
    result = switchToBalancer()
  } else if (command === 'status' || command === undefined) {
    result = reportStatus()
  } else {
    logger.error(
      `auth: unknown command \`${command}\`.\n` +
        '  Saw:   an argument that is not connectors, balancer, or status.\n' +
        '  Fix:   node scripts/vowen/ai/balancer/auth.mts <connectors|balancer|status>.',
    )
    return 1
  }
  for (let i = 0, { length } = result.lines; i < length; i += 1) {
    logger.log(result.lines[i]!)
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'flips ~/.claude/settings.json between the keel balancer route and the claude.ai login with connectors',
  help: `Usage: node scripts/vowen/ai/balancer/auth.mts <command>

  connectors  strip the balancer's base URL, aliases, and apiKeyHelper and set
              AI_BALANCER_ENABLED=0 so connectors load and stay loaded
  balancer    merge the balancer keys from .vowen.bak back onto your settings
              and set AI_BALANCER_ENABLED=1
  status      report which auth route settings.json currently reflects

The two routes cannot coexist: connectors need the claude.ai login with no
competing auth source, and the balancer IS one (a base URL plus an apiKeyHelper
key). Claude Code reads settings.json at startup, so a change takes effect on
the NEXT launch - close every session and reopen. Each change first copies
settings.json to settings.json.vowen.bak as a full safety net; \`balancer\`
reads that reference but restores ONLY the balancer keys, so a model, hook, or
permission you changed while on the login is never paved over.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
