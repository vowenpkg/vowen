import path from 'node:path'
import os from 'node:os'
import process from 'node:process'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { isWin32 } from '@fleet/lib-stable/constants/platform'

import { coordinateCredentialKeychainOperation } from '../../auth/keychain/prompt/client.mts'
import type { CredentialPromptCoordinatorOptions } from '../../auth/keychain/prompt/client.mts'
import { resolveNpmBrowserSelection } from '../browser/selection.mts'

export interface NpmLoginRequestIdentity {
  readonly intent: 'ensure' | 'login'
  readonly tool: 'npm' | 'pnpm'
  readonly args: readonly string[]
  readonly browserId: string | undefined
  readonly account: string | undefined
  readonly reauthenticate: boolean
  readonly registry: string | undefined
  readonly userConfig: string | undefined
  readonly globalConfig: string | undefined
  readonly cwd: string | undefined
  readonly home: string | undefined
  readonly xdgConfigHome: string | undefined
}

export interface NpmLoginCoordinatorOptions {
  readonly socketPath?: string | undefined
  readonly metadataPath?: string | undefined
}

export class NpmLoginExitCodeError extends Error {
  readonly exitCode: number

  constructor(exitCode: number) {
    super('npm login did not complete successfully.')
    this.exitCode = exitCode
    this.name = 'NpmLoginExitCodeError'
  }
}

const pendingOperations = new Map<string, Promise<unknown>>()

export interface NpmLoginIdentityInput {
  readonly intent?: 'ensure' | 'login' | undefined
  readonly tool: 'npm' | 'pnpm'
  readonly args: readonly string[]
  readonly browserId: string | undefined
  readonly reauthenticate: boolean
  readonly env: NodeJS.ProcessEnv
  readonly cwd: string | undefined
}

export async function resolveNpmLoginRequestIdentity(
  input: NpmLoginIdentityInput,
): Promise<NpmLoginRequestIdentity> {
  const selection = await resolveNpmBrowserSelection(
    input.browserId === undefined ? undefined : { browserId: input.browserId },
  )
  const registry = JSON.stringify([
    input.env['npm_config_registry'],
    input.env['NPM_CONFIG_REGISTRY'],
    input.env['pnpm_config_registry'],
    input.env['PNPM_CONFIG_REGISTRY'],
  ])
  const userConfig = JSON.stringify([
    input.env['npm_config_userconfig'],
    input.env['NPM_CONFIG_USERCONFIG'],
    input.env['pnpm_config_userconfig'],
    input.env['PNPM_CONFIG_USERCONFIG'],
  ])
  const globalConfig = JSON.stringify([
    input.env['npm_config_globalconfig'],
    input.env['NPM_CONFIG_GLOBALCONFIG'],
    input.env['pnpm_config_globalconfig'],
    input.env['PNPM_CONFIG_GLOBALCONFIG'],
  ])
  return {
    intent: input.intent ?? 'login',
    tool: input.tool,
    args: input.args,
    browserId: input.browserId,
    account: selection?.account,
    reauthenticate: input.reauthenticate,
    registry,
    userConfig,
    globalConfig,
    cwd: input.cwd,
    home: input.env['HOME'],
    xdgConfigHome: input.env['XDG_CONFIG_HOME'],
  }
}

export function npmLoginRequestKey(identity: NpmLoginRequestIdentity): string {
  if (identity.args[0] !== 'login') {
    throw new Error(
      'Only npm login operations can share a pending browser prompt.',
    )
  }
  return JSON.stringify([
    'npm-login-v1',
    identity.intent,
    identity.tool,
    identity.args,
    identity.browserId,
    identity.account,
    identity.reauthenticate,
    identity.registry,
    identity.userConfig,
    identity.globalConfig,
    identity.cwd,
    identity.home,
    identity.xdgConfigHome,
  ])
}

export async function withPendingNpmLogin<T>(
  identity: NpmLoginRequestIdentity,
  operation: () => Promise<T>,
  options: NpmLoginCoordinatorOptions = {},
): Promise<T> {
  const config = { __proto__: null, ...options }
  const key = npmLoginRequestKey(identity)
  if (
    (getEnvValue('VITEST') || getEnvValue('VITEST_WORKER_ID')) &&
    config.vowenPath === undefined
  ) {
    throw new Error(
      'npm login coordinator tests must use an isolated socket path.',
    )
  }
  if (isWin32()) {
    // Windows coalesces duplicate login requests in this process only.
    return await withPendingNpmLoginInProcess(key, operation)
  }
  const directory = path.join(
    os.tmpdir(),
    `socket-npm-login-${process.getuid?.() ?? process.pid}`,
  )
  const socketPath =
    config.vowenPath ?? path.join(directory, 'coordinator.sock')
  const metadataPath =
    config.metadataPath ??
    path.join(path.dirname(socketPath), 'coordinator.json')
  const coordinatorOptions: CredentialPromptCoordinatorOptions = {
    socketPath,
    metadataPath,
  }
  return await coordinateCredentialKeychainOperation(
    key,
    operation,
    coordinatorOptions,
  )
}

export async function withPendingNpmLoginExitCode(
  identity: NpmLoginRequestIdentity,
  operation: () => Promise<number>,
  options: NpmLoginCoordinatorOptions = {},
): Promise<number> {
  try {
    return await withPendingNpmLogin(
      identity,
      async () => {
        const exitCode = await operation()
        if (exitCode !== 0) {
          throw new NpmLoginExitCodeError(exitCode)
        }
        return 0
      },
      options,
    )
  } catch (error) {
    if (error instanceof NpmLoginExitCodeError) {
      return error.exitCode
    }
    throw error
  }
}

async function withPendingNpmLoginInProcess<T>(
  key: string,
  operation: () => Promise<T>,
): Promise<T> {
  const active = pendingOperations.get(key)
  if (active !== undefined) {
    return await (active as Promise<T>)
  }
  const pending = Promise.resolve().then(operation)
  pendingOperations.set(key, pending)
  try {
    return await pending
  } finally {
    if (pendingOperations.get(key) === pending) {
      pendingOperations.delete(key)
    }
  }
}
