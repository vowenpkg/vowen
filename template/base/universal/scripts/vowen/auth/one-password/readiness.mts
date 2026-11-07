/**
 * @file Probe desktop-backed 1Password CLI readiness within a bounded wait.
 */

import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import { getOnePasswordRuntime } from '@fleet/lib-stable/secrets/one-password'
import { CredentialOperationError } from '../operation-error.mts'
import { withOnePasswordRead } from './request.mts'

export type OnePasswordReadiness =
  | 'ready'
  | 'authorization-required'
  | 'cli-unavailable'
  | 'timed-out'

export interface OnePasswordReadinessRuntime {
  env: Record<string, string | undefined>
  spawn: (
    command: string,
    args: string[],
    options: {
      env: Record<string, string | undefined>
      encoding: 'utf8'
      stdio: 'pipe'
      stdioString: true
      timeout: number
      killSignal: 'SIGKILL'
    },
  ) => { status: number | null; error?: Error | undefined }
}

export async function probeOnePasswordReadiness(
  account: string,
  runtime: OnePasswordReadinessRuntime = {
    env: getOnePasswordRuntime().env,
    spawn: spawnSync,
  },
): Promise<OnePasswordReadiness> {
  const env: Record<string, string | undefined> = {}
  for (const [name, value] of Object.entries(runtime.env)) {
    if (!name.toUpperCase().startsWith('OP_')) {
      env[name] = value
    }
  }
  env['OP_BIOMETRIC_UNLOCK_ENABLED'] = 'true'
  try {
    const args = ['whoami', '--account', account]
    return await withOnePasswordRead(
      account,
      args,
      () => {
        const result = runtime.spawn('op', args, {
          env,
          encoding: 'utf8',
          stdio: 'pipe',
          stdioString: true,
          timeout: 60_000,
          killSignal: 'SIGKILL',
        })
        if (result.error !== undefined) {
          if (errorCode(result.error) === 'ENOENT') {
            return 'cli-unavailable'
          }
          throw new CredentialOperationError('one-password-auth-pending')
        }
        if (result.status !== 0) {
          throw new CredentialOperationError('one-password-auth-pending')
        }
        return 'ready'
      },
      { env, resultKind: 'readiness' },
    )
  } catch (error) {
    if (error instanceof CredentialOperationError) {
      throw error
    }
    if (errorCode(error) === 'ENOENT') {
      return 'cli-unavailable'
    }
    throw new CredentialOperationError('one-password-auth-pending')
  }
}

function errorCode(error: unknown): unknown {
  return error !== null && typeof error === 'object' && 'code' in error
    ? error.code
    : undefined
}

export function onePasswordReadinessFailure(
  error: unknown,
): OnePasswordReadiness {
  if (error !== null && typeof error === 'object' && 'code' in error) {
    if (error.code === 'ENOENT') {
      return 'cli-unavailable'
    }
    if (error.code === 'ETIMEDOUT') {
      return 'timed-out'
    }
  }
  return 'authorization-required'
}
