import crypto from 'node:crypto'
import process from 'node:process'

import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { currentLocalPrincipal } from '../identity.mts'
import { runCredentialKeychainAccess } from '../keychain-access.mts'
import { withCredentialKeychainRead } from '../keychain-prompt.mts'
import { verifyGhCliCredential } from './storage.mts'

export type GhKeychainRecoveryStage =
  | 'platform'
  | 'unlock'
  | 'native-storage'
  | 'keel-storage'
  | 'coordinator'

export type GhKeychainRecoveryOutcome =
  | { ok: true }
  | {
      ok: false
      stage: GhKeychainRecoveryStage
      reason: string
      processStatus?: number | null | undefined
      spawnErrorCode?: GhKeychainSpawnErrorCode | undefined
      diagnostic?: GhKeychainUnlockDiagnostic | undefined
    }

export type GhKeychainSpawnErrorCode =
  | 'EACCES'
  | 'ENOENT'
  | 'ENOBUFS'
  | 'EPERM'
  | 'ETIMEDOUT'
  | 'other'

export type GhKeychainUnlockDiagnostic =
  | 'authentication-failed'
  | 'authorization-denied'
  | 'interaction-required'
  | 'keychain-not-found'
  | 'output-overflow'
  | 'process-terminated'
  | 'spawn-failed'
  | 'unknown'

export class GhKeychainRecoveryError extends Error {
  readonly stage: GhKeychainRecoveryStage
  readonly reason: string
  readonly processStatus?: number | null | undefined
  readonly spawnErrorCode?: GhKeychainSpawnErrorCode | undefined
  readonly diagnostic?: GhKeychainUnlockDiagnostic | undefined

  constructor(
    stage: GhKeychainRecoveryStage,
    reason: string,
    details?:
      | {
          processStatus?: number | null | undefined
          spawnErrorCode?: GhKeychainSpawnErrorCode | undefined
          diagnostic?: GhKeychainUnlockDiagnostic | undefined
        }
      | undefined,
  ) {
    super('GitHub Keychain recovery needs attended follow-up.')
    this.stage = stage
    this.reason = reason
    this.processStatus = details?.processStatus
    this.spawnErrorCode = details?.spawnErrorCode
    this.diagnostic = details?.diagnostic
  }
}

interface GhKeychainUnlockResult {
  processStatus: number | null
  spawnErrorCode?: GhKeychainSpawnErrorCode | undefined
  diagnostic: GhKeychainUnlockDiagnostic
  failed: boolean
}

const UNLOCK_STDERR_LIMIT = 16 * 1024

function spawnErrorCode(error: unknown): GhKeychainSpawnErrorCode | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined
  }
  const code = error.code
  return code === 'EACCES' ||
    code === 'ENOBUFS' ||
    code === 'ENOENT' ||
    code === 'EPERM' ||
    code === 'ETIMEDOUT'
    ? code
    : 'other'
}

function unlockDiagnostic(stderr: string): GhKeychainUnlockDiagnostic {
  const message = stderr.toLowerCase()
  if (
    message.includes('user name or passphrase') ||
    message.includes('password is incorrect') ||
    message.includes('authentication failed')
  ) {
    return 'authentication-failed'
  }
  if (
    message.includes('user interaction is not allowed') ||
    message.includes('interaction is not allowed')
  ) {
    return 'authorization-denied'
  }
  if (
    message.includes('user canceled') ||
    message.includes('user cancelled') ||
    message.includes('operation was canceled') ||
    message.includes('operation was cancelled')
  ) {
    return 'interaction-required'
  }
  if (
    message.includes('specified item could not be found') ||
    message.includes('keychain could not be found') ||
    message.includes('no such keychain')
  ) {
    return 'keychain-not-found'
  }
  return 'unknown'
}

function unlockKeychain(): GhKeychainUnlockResult {
  const result = spawnSync('/usr/bin/security', ['unlock-keychain', '-u'], {
    encoding: 'utf8',
    stdio: ['ignore', 'ignore', 'pipe'],
    maxBuffer: UNLOCK_STDERR_LIMIT,
  })
  if (result.error !== undefined) {
    const code = spawnErrorCode(result.error)
    return {
      processStatus: result.status,
      ...(code === undefined ? {} : { spawnErrorCode: code }),
      diagnostic: code === 'ENOBUFS' ? 'output-overflow' : 'spawn-failed',
      failed: true,
    }
  }
  if (result.status === 0) {
    return { processStatus: 0, diagnostic: 'unknown', failed: false }
  }
  return {
    processStatus: result.status,
    diagnostic:
      result.status === null
        ? 'process-terminated'
        : unlockDiagnostic(String(result.stderr ?? '')),
    failed: true,
  }
}

function recoveryBindingId(
  expectedLogin: string | undefined,
  principal: { id: string; username: string },
): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify([
        'gh-keychain-recovery-v1',
        principal.id,
        principal.username,
        'github.com',
        expectedLogin?.toLowerCase() ?? '',
      ]),
    )
    .digest('hex')
}

function unlockFailure(result: GhKeychainUnlockResult): {
  reason: string
  attention: 'cancelled' | 'uncertain-failure'
  processStatus: number | null
  spawnErrorCode?: GhKeychainSpawnErrorCode | undefined
  diagnostic: GhKeychainUnlockDiagnostic
} {
  const reason =
    result.processStatus === 128 || result.diagnostic === 'interaction-required'
      ? 'cancelled'
      : result.processStatus === 51
        ? 'authentication-failed'
        : 'unlock-failed'
  return {
    reason,
    attention: reason === 'cancelled' ? 'cancelled' : 'uncertain-failure',
    processStatus: result.processStatus,
    ...(result.spawnErrorCode === undefined
      ? {}
      : { spawnErrorCode: result.spawnErrorCode }),
    diagnostic: result.diagnostic,
  }
}

export async function recoverGhKeychain(
  expectedLogin: string | undefined,
  options: { platform?: string | undefined } = {},
): Promise<GhKeychainRecoveryOutcome> {
  const platform = options.platform ?? process.platform
  if (platform !== 'darwin') {
    return { ok: false, stage: 'platform', reason: 'unsupported-platform' }
  }

  let bindingId: string
  try {
    bindingId = recoveryBindingId(expectedLogin, currentLocalPrincipal())
  } catch {
    return {
      ok: false,
      stage: 'coordinator',
      reason: 'keychain-coordinator-needs-attention',
    }
  }
  let failure:
    | {
        stage: GhKeychainRecoveryStage
        reason: string
        processStatus?: number | null | undefined
        spawnErrorCode?: GhKeychainSpawnErrorCode | undefined
        diagnostic?: GhKeychainUnlockDiagnostic | undefined
      }
    | undefined
  try {
    await withCredentialKeychainRead(bindingId, async () => {
      const access = await runCredentialKeychainAccess<boolean>({
        bindingId,
        mode: 'attended-retry',
        async operation() {
          try {
            if (await verifyGhCliCredential(expectedLogin)) {
              return { __proto__: null, outcome: 'ready', value: true }
            }
          } catch (error) {
            if (error instanceof GhKeychainRecoveryError) {
              failure = { stage: error.stage, reason: error.reason }
              return {
                __proto__: null,
                outcome: 'attention-required',
                reason: 'uncertain-failure',
              }
            }
          }

          let unlockResult: ReturnType<typeof unlockKeychain>
          try {
            unlockResult = unlockKeychain()
          } catch (error) {
            const code = spawnErrorCode(error)
            failure = {
              stage: 'unlock',
              reason: 'unlock-failed',
              ...(code === undefined ? {} : { spawnErrorCode: code }),
              diagnostic:
                code === 'ENOBUFS' ? 'output-overflow' : 'spawn-failed',
            }
            return {
              __proto__: null,
              outcome: 'attention-required',
              reason: 'uncertain-failure',
            }
          }
          if (unlockResult.failed) {
            const result = unlockFailure(unlockResult)
            failure = {
              stage: 'unlock',
              reason: result.reason,
              processStatus: result.processStatus,
              ...(result.spawnErrorCode === undefined
                ? {}
                : { spawnErrorCode: result.spawnErrorCode }),
              diagnostic: result.diagnostic,
            }
            return {
              __proto__: null,
              outcome: 'attention-required',
              reason: result.attention,
            }
          }

          let nativeStorageReady = false
          try {
            nativeStorageReady = await verifyGhCliCredential(expectedLogin)
          } catch (error) {
            if (error instanceof GhKeychainRecoveryError) {
              failure = { stage: error.stage, reason: error.reason }
              return {
                __proto__: null,
                outcome: 'attention-required',
                reason: 'uncertain-failure',
              }
            }
            nativeStorageReady = false
          }
          if (!nativeStorageReady) {
            failure = {
              stage: 'native-storage',
              reason: 'native-auth-not-verified',
            }
            return {
              __proto__: null,
              outcome: 'attention-required',
              reason: 'uncertain-failure',
            }
          }

          return { __proto__: null, outcome: 'ready', value: true }
        },
      })
      if (access.outcome !== 'ready') {
        const failedStage = failure?.stage ?? 'coordinator'
        const failedReason =
          failure?.reason ?? 'keychain-coordinator-needs-attention'
        throw new GhKeychainRecoveryError(
          failedStage,
          failedReason,
          failedStage === 'unlock' ? failure : undefined,
        )
      }
    })
    return { ok: true }
  } catch (error) {
    if (error instanceof GhKeychainRecoveryError) {
      return {
        ok: false,
        stage: error.stage,
        reason: error.reason,
        ...(error.processStatus === undefined
          ? {}
          : { processStatus: error.processStatus }),
        ...(error.spawnErrorCode === undefined
          ? {}
          : { spawnErrorCode: error.spawnErrorCode }),
        ...(error.diagnostic === undefined
          ? {}
          : { diagnostic: error.diagnostic }),
      }
    }
    return {
      ok: false,
      stage: failure?.stage ?? 'coordinator',
      reason: failure?.reason ?? 'keychain-coordinator-needs-attention',
    }
  }
}
