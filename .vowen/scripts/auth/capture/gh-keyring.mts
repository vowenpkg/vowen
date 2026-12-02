#!/usr/bin/env node
/**
 * @file Capture native GitHub CLI credentials into the verified vowen slot.
 */

import process from 'node:process'

import { safeProcessEnv } from '../../process/safe-env.mts'
import { spawn, spawnSync } from '../../process/child-process.mts'

import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import { getScriptLogger } from '../../process/script-output.mts'
import { spawnGhDeviceFlowWith } from '../../registry/gh-device-flow.mts'
import {
  CredentialKeychainReadError,
  credentialKeychainReadKey,
} from '../keychain/store.mts'
import { withCredentialKeychainRead } from '../keychain-prompt.mts'
import { CredentialKeychainPromptCoordinationError } from '../keychain/prompt/client.mts'
import { orgReposReachable } from '../gh/org-reach.mts'
import { ghTokenIsUsable, isExpiringGhToken } from '../gh/token-predicates.mts'
import { importGhTokenIntoFnox, removeGhTokenFromFnox } from '../gh/fnox.mts'

import type { ScriptMeta } from '../../process/main/run.mts'

export const SCRIPT_META: ScriptMeta = {
  describe: 'capture native gh credentials into the verified vowen slot',
  help: 'Usage: node capture/gh-keyring.mts\nReads the native github.com login, opens browser login when unavailable, validates repository access, then stores a protected copy and verifies Keychain readback. Prints metadata only.',
  json: 'result',
}

export type CaptureOutcome =
  | {
      stored: true
      length: number
      expiring?: boolean | undefined
      storage?: 'fnox' | 'native-cli' | undefined
    }
  | {
      stored: false
      reason: string
      stage: 'attention' | 'candidate' | 'storage'
    }

export async function storeCaptured(
  token: string | undefined,
): Promise<CaptureOutcome> {
  if (!ghTokenIsUsable(token)) {
    return {
      stored: false,
      reason: 'token absent or too short',
      stage: 'candidate',
    }
  }
  if (!orgReposReachable(token)) {
    return {
      stored: false,
      reason: 'candidate cannot read the required repository',
      stage: 'candidate',
    }
  }
  // Expiring gh CLI tokens (`ghu_*`) carry a native refresh token owned by
  // `gh`. Copying a static snapshot into Fnox overrides `gh`'s native keyring
  // with an expiring `GH_TOKEN` env var and disables auto-refresh. Keep the
  // credential in `gh`'s native storage and retrieve it on demand via
  // `gh auth token`.
  if (isExpiringGhToken(token)) {
    try {
      removeGhTokenFromFnox()
    } catch {
      // Best-effort cleanup so a stale static Fnox copy cannot shadow native `gh`.
    }
    return {
      stored: true,
      length: token.length,
      expiring: true,
      storage: 'native-cli',
    }
  }
  let imported: ReturnType<typeof importGhTokenIntoFnox>
  let importFailureReason: string | undefined
  try {
    imported = importGhTokenIntoFnox(token)
  } catch (error) {
    imported = { ok: false }
    if (error instanceof Error && /fnox is unavailable/u.test(error.message)) {
      importFailureReason = error.message
    }
  }
  if (!imported.ok) {
    return {
      stored: false,
      reason:
        importFailureReason ??
        'fnox could not store and verify the GitHub credential; check the configured keychain provider and retry capture',
      stage: 'storage',
    }
  }
  return { stored: true, length: token.length }
}

function nativeGhEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const nativeEnv = { ...env }
  delete nativeEnv['GH_TOKEN']
  delete nativeEnv['GITHUB_TOKEN']
  delete nativeEnv['GH_ENTERPRISE_TOKEN']
  delete nativeEnv['GITHUB_ENTERPRISE_TOKEN']
  return nativeEnv
}

function spawnNativeGhLogin(
  command: string,
  args: string[],
  config: Record<string, unknown>,
): Promise<unknown> {
  const opts = { __proto__: null, ...config } as typeof config
  return spawn(command, args, {
    ...opts,
    env: nativeGhEnvironment(opts['env'] as NodeJS.ProcessEnv),
  })
}

export async function readNativeGhCredential(): Promise<string | undefined> {
  return await withCredentialKeychainRead(
    credentialKeychainReadKey({ service: 'github.com', account: 'gh-auth' }),
    async () => {
      try {
        const result = spawnSync(
          'gh',
          ['auth', 'token', '--hostname', 'github.com'],
          {
            env: {
              ...nativeGhEnvironment(safeProcessEnv() ?? {}),
              GH_PROMPT_DISABLED: '1',
            },
            encoding: 'utf8',
            shell: false,
            stdio: ['ignore', 'pipe', 'pipe'],
            timeout: 15_000,
          },
        )
        const token = String(result.stdout ?? '').trim()
        if (result.error !== undefined || result.status !== 0) {
          throw new CredentialKeychainReadError(
            result.status === 128 ? 'cancelled' : 'uncertain-failure',
            result.status,
          )
        }
        return ghTokenIsUsable(token) ? token : undefined
      } catch (error) {
        if (error instanceof CredentialKeychainReadError) {
          throw error
        }
        // oxlint-disable-next-line vowen/prefer-undefined-over-null -- Native processes use null when no exit status is available.
        throw new CredentialKeychainReadError('uncertain-failure', null)
      }
    },
  )
}

export async function captureFromGh(): Promise<CaptureOutcome> {
  let token: string | undefined
  try {
    token = await readNativeGhCredential()
  } catch (error) {
    return {
      stored: false,
      reason:
        error instanceof CredentialKeychainPromptCoordinationError
          ? `${error.code}: ${error.message} Follow the documented coordinator recovery steps before retrying.`
          : error instanceof CredentialKeychainReadError
            ? `native Keychain read ${error.reason}; retry capture`
            : 'native Keychain read needs attention; retry capture',
      stage: 'attention',
    }
  }
  if (token === undefined || !orgReposReachable(token)) {
    try {
      await spawnGhDeviceFlowWith(spawnNativeGhLogin)
    } catch {
      return {
        stored: false,
        reason: 'browser login could not complete; retry capture',
        stage: 'candidate',
      }
    }
    try {
      token = await readNativeGhCredential()
    } catch (error) {
      return {
        stored: false,
        reason:
          error instanceof CredentialKeychainPromptCoordinationError
            ? `${error.code}: ${error.message} Follow the documented coordinator recovery steps before retrying.`
            : error instanceof CredentialKeychainReadError
              ? `native Keychain read ${error.reason}; retry capture`
              : 'native Keychain read needs attention; retry capture',
        stage: 'attention',
      }
    }
  }
  return await storeCaptured(token)
}

async function main(): Promise<void> {
  const outcome = await captureFromGh()
  getScriptLogger().log(JSON.stringify(outcome))
  if (!outcome.stored) {
    process.exitCode = 1
  }
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
