/**
 * @file The balancer's routing configuration, read from Claude settings.
 *   A LEAF on purpose. Both the in-harness restart path (`probe.mts`) and the
 *   out-of-harness supervisor (`ai-balancer/service.mts`) need this answer, and
 *   `probe.mts` already imports the supervisor to hand off restarts. Reading it
 *   from either of those would close an import cycle, and duplicating it would
 *   let the supervised proxy and the hook-spawned proxy route differently.
 *   That divergence is not hypothetical. It caused a live outage: a supervised
 *   proxy started without this value, fell back to its default provider, and
 *   forwarded an Anthropic key to a different upstream. The upstream rejected
 *   it and the operator saw "The API key you provided is invalid" — an
 *   authentication error whose real cause was a routing default.
 */

import { readFileSync } from 'node:fs'
import os from 'node:os'
import { sharedClaudeSettingsJsonPath } from '../paths/util.mts'

export const PRIMARY_PROVIDER_ENV = 'AI_BALANCER_PRIMARY_PROVIDER'

/**
 * The configured primary provider, or undefined when none is set.
 *
 * Answers undefined for every failure — absent file, unreadable file, malformed
 * JSON, wrong shape — because a missing setting and an unparsable one lead to
 * the same caller behavior, and this sits in a hook's startup path where
 * throwing would cost the session.
 */
export function balancerPrimaryProvider(
  options?: { readonly settingsPath?: string | undefined } | undefined,
): string | undefined {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const settingsPath =
    opts.settingsPath ?? sharedClaudeSettingsJsonPath(os.homedir())
  try {
    const parsed: unknown = JSON.parse(readFileSync(settingsPath, 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) {
      return undefined
    }
    const env = (parsed as { env?: unknown | undefined }).env
    if (typeof env !== 'object' || env === null) {
      return undefined
    }
    const value = (env as Record<string, unknown>)[PRIMARY_PROVIDER_ENV]
    return typeof value === 'string' && value ? value : undefined
  } catch {
    return undefined
  }
}
