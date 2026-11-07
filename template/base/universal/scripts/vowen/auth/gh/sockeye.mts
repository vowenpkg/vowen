import crypto from 'node:crypto'
import { accessSync, constants, realpathSync } from 'node:fs'
import path from 'node:path'

import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'
import { getCwd } from '@fleet/lib-stable/git/repo'
import {
  spawn,
  spawnSync,
} from '@fleet/lib-stable/process/spawn/child'

import { resolveSockeyeExecutable } from '../../ci/local/credentials.mts'
import { REPO_ROOT } from '../../paths.mts'
import { currentLocalPrincipal } from '../identity.mts'
import type { CredentialLocalPrincipal } from '../types.mts'

export const GH_TOKEN_PASSTHROUGH_ENV = [
  'HOME',
  'PATH',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'XDG_CONFIG_HOME',
  'GH_CONFIG_DIR',
  'GH_BROWSER',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'CURL_CA_BUNDLE',
  'GIT_SSL_CAINFO',
] as const

export interface ExecutablePathDependencies {
  executable(file: string): boolean
  realpath(file: string): string
}

export interface ResolveExecutablePathOptions {
  readonly dependencies?: ExecutablePathDependencies | undefined
}

const EXECUTABLE_PATH_DEPENDENCIES: ExecutablePathDependencies = {
  executable(file) {
    try {
      accessSync(file, constants.X_OK)
      return true
    } catch {
      return false
    }
  },
  realpath: realpathSync,
}

export function resolveExecutablePath(
  executable: string,
  searchPath: string | undefined,
  options: ResolveExecutablePathOptions = {},
): string {
  const opts = { __proto__: null, ...options }
  const dependencies = opts.dependencies ?? EXECUTABLE_PATH_DEPENDENCIES
  if (path.isAbsolute(executable)) {
    if (dependencies.executable(executable)) {
      return dependencies.realpath(executable)
    }
  } else if (!executable.includes(path.sep)) {
    const directories = (searchPath ?? '').split(path.delimiter)
    for (let index = 0, { length } = directories; index < length; index += 1) {
      const directory = directories[index]!
      if (!path.isAbsolute(directory)) {
        continue
      }
      const candidate = path.join(directory, executable)
      if (dependencies.executable(candidate)) {
        return dependencies.realpath(candidate)
      }
    }
  }
  throw new Error(
    'Child executable resolution failed. Where: Sockeye GH child. Saw no executable at an absolute path or in absolute PATH entries; wanted an absolute executable path. Fix: install the GitHub CLI and add its absolute directory to PATH.',
  )
}

export function ghTokenBindingId({
  principal = currentLocalPrincipal(),
}: {
  principal?: CredentialLocalPrincipal | undefined
} = {}): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify([
        'sockeye-gh-cli-token-v1',
        principal.id,
        principal.username,
        'github.com',
      ]),
    )
    .digest('hex')
}

export function buildGhSockeyeImportArguments(
  principal: CredentialLocalPrincipal = currentLocalPrincipal(),
): string[] {
  return [
    'import-stdin',
    'GH_TOKEN',
    '--binding',
    ghTokenBindingId({ principal }),
  ]
}

export type GhSockeyeImportOutcome =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly reason: 'sockeye-import-unavailable' | 'sockeye-import-failed'
    }

export type SockeyeCredentialImportReadiness =
  | { readonly ready: true }
  | {
      readonly ready: false
      readonly reason: 'sockeye-unavailable' | 'touch-id-unavailable'
    }

export function sockeyeCredentialImportReadiness(
  options: {
    readonly environment?:
      | Readonly<Record<string, string | undefined>>
      | undefined
  } = {},
): SockeyeCredentialImportReadiness {
  const environment = { ...(options.environment ?? safeProcessEnv()) }
  delete environment['GH_TOKEN']
  delete environment['GITHUB_TOKEN']
  delete environment['GH_ENTERPRISE_TOKEN']
  delete environment['GITHUB_ENTERPRISE_TOKEN']
  let executable: string
  try {
    executable = resolveSockeyeExecutable(REPO_ROOT, environment)
  } catch {
    return { ready: false, reason: 'sockeye-unavailable' }
  }
  const result = spawnSync(executable, ['doctor'], {
    detached: false,
    env: environment,
    encoding: 'utf8',
    shell: false,
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: 5_000,
  })
  if (result.error !== undefined) {
    return { ready: false, reason: 'sockeye-unavailable' }
  }
  const lines = String(result.stdout ?? '').split(/\r?\n/u)
  if (!lines.some(line => line.startsWith('biometry: ready '))) {
    return { ready: false, reason: 'touch-id-unavailable' }
  }
  return { ready: true }
}

export async function importGhTokenIntoSockeye(
  token: string,
  options: {
    readonly environment?:
      | Readonly<Record<string, string | undefined>>
      | undefined
    readonly principal?: CredentialLocalPrincipal | undefined
  } = {},
): Promise<GhSockeyeImportOutcome> {
  const environment = { ...(options.environment ?? safeProcessEnv()) }
  delete environment['GH_TOKEN']
  delete environment['GITHUB_TOKEN']
  delete environment['GH_ENTERPRISE_TOKEN']
  delete environment['GITHUB_ENTERPRISE_TOKEN']
  let executable: string
  try {
    executable = resolveSockeyeExecutable(REPO_ROOT, environment)
  } catch {
    return { ok: false, reason: 'sockeye-import-unavailable' }
  }
  const capabilities = spawnSync(executable, ['capabilities'], {
    env: environment,
    encoding: 'utf8',
    shell: false,
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 5_000,
  })
  if (
    capabilities.error !== undefined ||
    capabilities.status !== 0 ||
    !String(capabilities.stdout ?? '').includes(
      'credential-stdin-import: bounded-pipe-v1',
    )
  ) {
    return { ok: false, reason: 'sockeye-import-unavailable' }
  }
  try {
    const child = spawn(
      executable,
      buildGhSockeyeImportArguments(options.principal),
      {
        detached: false,
        env: environment,
        shell: false,
        stdio: ['pipe', 'ignore', 'inherit'],
        throws: false,
      },
    )
    if (child.stdin === null) {
      child.process.kill()
      return { ok: false, reason: 'sockeye-import-failed' }
    }
    child.stdin.end(token)
    const result = await child
    return result.code === 0
      ? { ok: true }
      : { ok: false, reason: 'sockeye-import-failed' }
  } catch {
    return { ok: false, reason: 'sockeye-import-failed' }
  }
}

export function buildGhSockeyeRunArguments(
  command: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
  cwd: string,
  principal: CredentialLocalPrincipal,
): string[] {
  if (command.length === 0 || command[0]!.startsWith('-')) {
    throw new Error(
      'GitHub credential command is incomplete. Where: Sockeye GH runner. Saw no executable; wanted one exact child command. Fix: provide a command after --exec.',
    )
  }
  if (!path.isAbsolute(command[0]!)) {
    throw new Error(
      'GitHub credential command needs an absolute executable. Where: Sockeye GH runner. Saw a relative command path; wanted an absolute path. Fix: resolve the GitHub CLI through PATH before building the Sockeye request.',
    )
  }
  const args = [
    'run',
    '--credential',
    'GH_TOKEN',
    '--binding',
    ghTokenBindingId({ principal }),
  ]
  for (const name of GH_TOKEN_PASSTHROUGH_ENV) {
    if (environment[name] !== undefined) {
      args.push('--pass-env', name)
    }
  }
  args.push('--cwd', cwd, '--', ...command)
  return args
}

export interface GhSockeyeInvocation {
  readonly args: string[]
  readonly env: NodeJS.ProcessEnv
  readonly executable: string
}

export function buildGhSockeyeInvocation(
  command: readonly string[],
  options: {
    readonly cwd?: string | undefined
    readonly environment?:
      | Readonly<Record<string, string | undefined>>
      | undefined
    readonly principal?: CredentialLocalPrincipal | undefined
  } = {},
): GhSockeyeInvocation {
  const environment = { ...(options.environment ?? safeProcessEnv()) }
  delete environment['GH_TOKEN']
  delete environment['GITHUB_TOKEN']
  delete environment['GH_ENTERPRISE_TOKEN']
  delete environment['GITHUB_ENTERPRISE_TOKEN']
  const executable = resolveSockeyeExecutable(REPO_ROOT, environment)
  const childExecutable = resolveExecutablePath(
    command[0]!,
    environment['PATH'],
  )
  return Object.setPrototypeOf(
    {
      args: buildGhSockeyeRunArguments(
        [childExecutable, ...command.slice(1)],
        environment,
        options.cwd ?? getCwd(),
        options.principal ?? currentLocalPrincipal(),
      ),
      env: environment,
      executable,
    },
    null,
  )
}

export async function runWithNativeGhCredential(
  command: readonly string[],
): Promise<{ code: number }> {
  const invocation = buildGhSockeyeInvocation(command)
  const result = await spawn(invocation.executable, invocation.args, {
    env: invocation.env,
    shell: false,
    stdio: 'inherit',
    throws: false,
  })
  const output = Object.create(null) as { code: number }
  output.code = result.code ?? 1
  return output
}
