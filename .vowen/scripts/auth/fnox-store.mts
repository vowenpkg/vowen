import os from 'node:os'
import path from 'node:path'

import { safeProcessEnv } from '../process/safe-env.mts'
import { spawnSync } from '../process/child-process.mts'
import { resolveFnoxExecutable } from './gh/fnox.mts'

function fnoxSecretName(bindingId: string): string {
  if (!/^[a-f0-9]{40,64}$/u.test(bindingId)) {
    throw new Error('fnox credential binding ID is invalid.')
  }
  return `VOWEN_CREDENTIAL_${bindingId.toUpperCase()}`
}

function configPath(
  environment: Readonly<Record<string, string | undefined>>,
): string {
  const directory = environment['FNOX_CONFIG_DIR']
  const home = environment['HOME'] ?? os.homedir()
  return path.join(
    directory ?? path.join(home, '.config', 'fnox'),
    'config.toml',
  )
}

function cleanEnvironment(): NodeJS.ProcessEnv {
  const environment = { ...(safeProcessEnv() ?? {}) }
  delete environment['GH_TOKEN']
  delete environment['GITHUB_TOKEN']
  delete environment['GH_ENTERPRISE_TOKEN']
  delete environment['GITHUB_ENTERPRISE_TOKEN']
  return environment
}

function ensureProvider(
  executable: string,
  environment: NodeJS.ProcessEnv,
): void {
  spawnSync(
    executable,
    [
      '--config',
      configPath(environment),
      'provider',
      'add',
      'vowen',
      'keychain',
      '--global',
    ],
    { env: environment, encoding: 'utf8', shell: false, timeout: 10_000 },
  )
}

export function readFnoxCredential(bindingId: string): string | undefined {
  const environment = cleanEnvironment()
  const executable = resolveFnoxExecutable()
  const result = spawnSync(
    executable,
    ['--config', configPath(environment), 'get', fnoxSecretName(bindingId)],
    { env: environment, encoding: 'utf8', shell: false, timeout: 10_000 },
  )
  if (result.status !== 0 || result.error !== undefined) return undefined
  return String(result.stdout ?? '').trim() || undefined
}

export function writeFnoxCredential(bindingId: string, value: string): boolean {
  const environment = cleanEnvironment()
  const executable = resolveFnoxExecutable()
  ensureProvider(executable, environment)
  const result = spawnSync(
    executable,
    [
      '--config',
      configPath(environment),
      'set',
      fnoxSecretName(bindingId),
      '--global',
      '--provider',
      'vowen',
      '--key-name',
      bindingId,
    ],
    {
      env: environment,
      encoding: 'utf8',
      input: value,
      shell: false,
      timeout: 10_000,
    },
  )
  return result.status === 0 && result.error === undefined
}

export function promptFnoxCredential(bindingId: string): number {
  const environment = cleanEnvironment()
  const executable = resolveFnoxExecutable()
  ensureProvider(executable, environment)
  const result = spawnSync(
    executable,
    [
      '--config',
      configPath(environment),
      'set',
      fnoxSecretName(bindingId),
      '--global',
      '--provider',
      'vowen',
      '--key-name',
      bindingId,
    ],
    { env: environment, shell: false, stdio: 'inherit', timeout: 10_000 },
  )
  return result.status ?? 1
}
