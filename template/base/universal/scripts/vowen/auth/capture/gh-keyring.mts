#!/usr/bin/env node
/**
 * @file Capture native GitHub CLI credentials into the verified keel slot.
 */

import process from 'node:process'

import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'
import {
  spawn,
  spawnSync,
} from '@fleet/lib-stable/process/spawn/child'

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
import { ghTokenIsUsable, orgReposReachable } from '../gh/token-library.mts'
import { importGhTokenIntoSockeye } from '../gh/sockeye.mts'

import type { ScriptMeta } from '../../process/main/run.mts'

export const SCRIPT_META: ScriptMeta = {
  describe: 'capture native gh credentials into the verified keel slot',
  help: 'Usage: node capture/gh-keyring.mts\nReads the native github.com login, opens browser login when unavailable, validates repository access, then stores a protected copy and verifies Keychain readback. Prints metadata only.',
  json: 'result',
}

export type CaptureOutcome =
  | { stored: true; length: number }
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
  let imported: Awaited<ReturnType<typeof importGhTokenIntoSockeye>>
  try {
    imported = await importGhTokenIntoSockeye(token)
  } catch {
    imported = { ok: false, reason: 'sockeye-import-failed' }
  }
  if (!imported.ok) {
    return {
      stored: false,
      reason:
        imported.reason === 'sockeye-import-unavailable'
          ? 'Installed Sockeye needs the protected GitHub credential import feature; rebuild Sockeye and retry capture'
          : 'Sockeye could not store and verify the GitHub credential; retry capture after checking Keychain access',
      stage: 'storage',
    }
  }
  return { stored: true, length: token.length }
}

function nativeGhEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const nativeEnv = { ...env }
  delete nativeEnv['GH_TOKEN']
  delete nativeEnv['GITHUB_TOKEN']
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
            timeout: 10_000,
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
        // oxlint-disable-next-line keel/prefer-undefined-over-null -- Native processes use null when no exit status is available.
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
