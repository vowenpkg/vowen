/**
 * @file Auth-mode detection for the spend split: metered API key vs flat
 *   subscription. Codex records `auth_mode` in `~/.codex/auth.json`; OpenCode
 *   records one entry per provider in `~/.local/share/opencode/auth.json`.
 */

import crypto from 'node:crypto'

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

export type AuthMode = 'api-key' | 'subscription' | 'unknown'

export const CODEX_AUTH_PATH = path.join(
  getEnvValue('HOME') ?? '',
  '.codex',
  'auth.json',
)
export const OPENCODE_AUTH_PATH = path.join(
  getEnvValue('HOME') ?? '',
  '.local',
  'share',
  'opencode',
  'auth.json',
)

/**
 * One-way digest answering "same key as yesterday?" without leaking bytes.
 */
export function fingerprintCredential(credential: string): string {
  return crypto
    .createHash('sha256')
    .update(credential)
    .digest('hex')
    .slice(0, 12)
}

/**
 * The Codex auth-mode; `OPENAI_API_KEY` breaks a tie when the mode is absent.
 */
export function authModeOfCodexAuth(auth: Record<string, unknown>): AuthMode {
  const mode = auth['auth_mode']
  if (mode === 'chatgpt') {
    return 'subscription'
  }
  if (mode === 'apikey') {
    return 'api-key'
  }
  if (typeof auth['OPENAI_API_KEY'] === 'string' && auth['OPENAI_API_KEY']) {
    return 'api-key'
  }
  if (auth['tokens'] != null) {
    return 'subscription'
  }
  return 'unknown'
}

/**
 * The OpenCode auth-mode for one provider entry; `type` decides, not presence.
 */
export function authModeOfOpencodeAuth(
  auth: Record<string, unknown>,
): AuthMode {
  const type = auth['type']
  if (type === 'api') {
    return 'api-key'
  }
  if (type === 'oauth') {
    return 'subscription'
  }
  return 'unknown'
}

/**
 * Per-provider modes; a missing file returns an empty map — unconfigured, not
 * an error.
 */
export async function readOpencodeAuthModes(
  options: {
    readonly authPath?: string | undefined
  } = {},
): Promise<Map<string, AuthMode>> {
  const authPath = options.authPath ?? OPENCODE_AUTH_PATH
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(authPath, 'utf8'))
  } catch {
    return new Map()
  }
  const modes = new Map<string, AuthMode>()
  if (parsed == null || typeof parsed !== 'object') {
    return modes
  }
  for (const [provider, entry] of Object.entries(parsed)) {
    modes.set(
      provider,
      entry != null && typeof entry === 'object'
        ? authModeOfOpencodeAuth(entry as Record<string, unknown>)
        : 'unknown',
    )
  }
  return modes
}

/**
 * The Codex mode; `unknown` on read failure — a wrong guess flips the split.
 */
export async function readCodexAuthMode(
  options: {
    readonly authPath?: string | undefined
  } = {},
): Promise<AuthMode> {
  const authPath = options.authPath ?? CODEX_AUTH_PATH
  try {
    const parsed = JSON.parse(await readFile(authPath, 'utf8')) as Record<
      string,
      unknown
    >
    return authModeOfCodexAuth(parsed)
  } catch {
    return 'unknown'
  }
}
