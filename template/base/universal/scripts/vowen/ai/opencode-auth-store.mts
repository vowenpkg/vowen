import { sharedLocalSharePath } from '../paths/util.mts'
/**
 * @file OpenCode's own credential store, read the way FireConnect's keychain
 *   item is read for Fireworks.
 *   Every offload provider has a tool that already holds its key: Fireworks has
 *   `fireconnect login`, and OpenCode Zen / Go have `/connect`. Reading that
 *   store means signing in with the vendor's own tool is enough, and no
 *   operator copies a key by hand into a second place where it can drift or be
 *   forgotten on rotation.
 *   The difference from Fireworks is only WHERE the tool puts it. FireConnect
 *   writes a macOS keychain item; OpenCode writes
 *   `~/.local/share/opencode/auth.json`. `api-key-helper.mjs` already reads
 *   that file for the Anthropic entry, so this is the same source generalized
 *   rather than a new dependency.
 *   Read-only, and never written: `/connect` owns the file. A keel slot that
 *   wants to OVERRIDE what OpenCode holds sets the keychain slot, which
 *   resolveCredential checks first.
 */

import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

/**
 * The provider keys OpenCode uses in `auth.json`, matching the ids in its
 * config (`opencode/<model>` and `opencode-go/<model>`).
 */
export const OPENCODE_ZEN_PROVIDER = 'opencode' as const
export const OPENCODE_GO_PROVIDER = 'opencode-go' as const

/**
 * The auth store path, honouring XDG the way OpenCode itself does.
 *
 * `XDG_DATA_HOME` is read rather than assumed so a machine that relocates its
 * data dir is still found; without it the fallback is the XDG default.
 */
export function openCodeAuthPath(env: NodeJS.ProcessEnv = process.env): string {
  const dataHome = env['XDG_DATA_HOME']
  const base =
    dataHome && dataHome.length > 0
      ? dataHome
      : sharedLocalSharePath(os.homedir())
  return path.join(base, 'opencode', 'auth.json')
}

/**
 * The API key OpenCode holds for `provider`, or undefined.
 *
 * Only an `api`-type entry yields a key. OpenCode also stores `oauth` entries,
 * whose access token EXPIRES — handing one to a long-lived balancer would
 * authenticate now and fail later, in a way that reads as the provider being
 * down rather than the credential being the wrong kind.
 */
export function readOpenCodeApiKey(
  provider: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(openCodeAuthPath(env), 'utf8'))
  } catch {
    return undefined
  }
  if (!isPlainObject(parsed)) {
    return undefined
  }
  const entry = parsed[provider]
  if (!isPlainObject(entry) || entry['type'] !== 'api') {
    return undefined
  }
  const key = entry['key']
  return typeof key === 'string' && key.length > 0 ? key : undefined
}
