import { writeFileSync } from 'node:fs'
import path from 'node:path'

import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'
import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { readNpmRegistryToken } from '../../ai/provider-credentials.mts'
import { CredentialKeychainReadError } from '../../auth/keychain/store.mts'
import { writeSecret } from '../../auth/keychain/store.mts'
import { withOnePasswordRead } from '../../auth/one-password/request.mts'
import { CredentialOperationError } from '../../auth/operation-error.mts'
import { npmScratchCwd } from '../../registry/npm/shared.mts'
import { readPnpmRegistryToken } from '../auth-token.mts'

const NPM_KEYCHAIN_SERVICE = 'socket-keel-npm-registry'
const NPM_KEYCHAIN_ACCOUNT = 'registry-token'

export function npmWhoamiWithToken(
  token: string,
  env: NodeJS.ProcessEnv,
): string | undefined {
  const scratch = npmScratchCwd()
  const configPath = path.join(scratch, `userconfig-${Date.now()}`)
  try {
    writeFileSync(
      configPath,
      `//registry.npmjs.org/:_authToken=${token}\n`,
      'utf8',
    )
    const probe = spawnSync('npm', ['whoami', `--userconfig=${configPath}`], {
      cwd: scratch,
      env,
      shell: isWin32(),
      timeout: 30_000,
    })
    const account = String(probe.stdout ?? '').trim()
    return probe.status === 0 && account ? account : undefined
  } catch {
    return undefined
  } finally {
    try {
      safeDeleteSync(configPath)
    } catch {}
  }
}

export function installNpmToken(
  token: string,
  env: NodeJS.ProcessEnv,
): boolean {
  // oxlint-disable-next-line keel/prefer-async-spawn -- one-shot sync
  const npm = spawnSync(
    'npm',
    [
      'config',
      'set',
      `//registry.npmjs.org/:_authToken=${token}`,
      '--location=user',
    ],
    {
      cwd: npmScratchCwd(),
      env,
      shell: isWin32(),
      stdio: 'ignore',
      timeout: 30_000,
    },
  )
  // oxlint-disable-next-line keel/prefer-async-spawn -- one-shot sync
  const pnpm = spawnSync(
    'pnpm',
    ['config', 'set', '//registry.npmjs.org/:_authToken', token, '--global'],
    {
      cwd: npmScratchCwd(),
      env,
      shell: isWin32(),
      stdio: 'ignore',
      timeout: 30_000,
    },
  )
  return npm.status === 0 && pnpm.status === 0
}

export async function storeKeychainNpmToken(token: string): Promise<boolean> {
  await writeSecret({
    service: NPM_KEYCHAIN_SERVICE,
    account: NPM_KEYCHAIN_ACCOUNT,
    value: token,
  })
  return true
}

export async function persistNpmLoginToken(
  tool: 'npm' | 'pnpm',
): Promise<void> {
  if (tool !== 'pnpm') {
    return
  }
  const token = readPnpmRegistryToken()
  if (token) {
    await storeKeychainNpmToken(token)
  }
}

export async function resolveNpmAuth(
  env: NodeJS.ProcessEnv,
  whoami: (tool: 'npm' | 'pnpm', env: NodeJS.ProcessEnv) => string | undefined,
  whoamiWithToken: (
    token: string,
    env: NodeJS.ProcessEnv,
  ) => string | undefined,
): Promise<{
  account: string | undefined
  keychainReadError?: CredentialKeychainReadError | undefined
  token: string | undefined
  source: string
}> {
  const live = whoami('npm', env)
  if (live) {
    return { account: live, token: undefined, source: 'ambient config' }
  }
  let keychain: string | undefined
  let keychainReadError: CredentialKeychainReadError | undefined
  try {
    keychain = await readNpmRegistryToken()
  } catch (error) {
    if (!(error instanceof CredentialKeychainReadError)) {
      throw error
    }
    keychainReadError = error
  }
  if (keychain) {
    const account = whoamiWithToken(keychain, env)
    if (account) {
      return { account, token: keychain, source: 'keychain' }
    }
  }
  const onePassword = await readOnePasswordNpmToken(env)
  if (onePassword) {
    const account = whoamiWithToken(onePassword, env)
    if (account) {
      return {
        account,
        ...(keychainReadError ? { keychainReadError } : {}),
        token: onePassword,
        source: '1Password',
      }
    }
  }
  return {
    account: undefined,
    ...(keychainReadError ? { keychainReadError } : {}),
    token: undefined,
    source: 'none',
  }
}

async function readOnePasswordNpmToken(
  env: NodeJS.ProcessEnv,
): Promise<string | undefined> {
  const reference = env['KEEL_NPM_1PASSWORD_REF']
  if (!reference) {
    return undefined
  }
  const account = env['OP_ACCOUNT']
  const args = ['read', reference, ...(account ? ['--account', account] : [])]
  return await withOnePasswordRead(
    account ?? '',
    args,
    () => {
      const result = spawnSync('op', args, {
        env,
        timeout: 30_000,
        encoding: 'utf8',
        stdio: 'pipe',
        stdioString: true,
        killSignal: 'SIGKILL',
      })
      if (result.error !== undefined) {
        if ('code' in result.error && result.error.code === 'ETIMEDOUT') {
          throw new CredentialOperationError('source-timeout')
        }
        throw new CredentialOperationError('source-command-failed')
      }
      if (result.status !== 0) {
        throw new CredentialOperationError('source-command-failed')
      }
      const token = String(result.stdout ?? '').trim()
      if (!token) {
        throw new CredentialOperationError('source-value-invalid')
      }
      return token
    },
    { env },
  )
}
