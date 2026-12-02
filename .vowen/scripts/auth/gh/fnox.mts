import { existsSync } from 'node:fs'
import { safeProcessEnv } from '../../process/safe-env.mts'
import { spawn, spawnSync } from '../../process/child-process.mts'
import { managedFnoxPath } from '../../setup/security/lib/managed-scanners.mts'

export function resolveFnoxExecutable(): string {
  const managed = managedFnoxPath()
  if (existsSync(managed)) {
    return managed
  }
  throw new Error(
    'fnox is unavailable. Install it with `pnpm run setup:security-tools` and retry.',
  )
}

export function fnoxCredentialImportReadiness():
  | { readonly ready: true }
  | { readonly ready: false; readonly reason: 'fnox-unavailable' } {
  try {
    resolveFnoxExecutable()
    return { ready: true }
  } catch {
    return { ready: false, reason: 'fnox-unavailable' }
  }
}

function stripGhTokenEnv(
  environment?: Readonly<Record<string, string | undefined>> | undefined,
): NodeJS.ProcessEnv {
  const cleaned = { ...(environment ?? safeProcessEnv() ?? {}) }
  delete cleaned['GH_TOKEN']
  delete cleaned['GITHUB_TOKEN']
  delete cleaned['GH_ENTERPRISE_TOKEN']
  delete cleaned['GITHUB_ENTERPRISE_TOKEN']
  return cleaned
}

export function importGhTokenIntoFnox(
  token: string,
  options: {
    readonly environment?:
      | Readonly<Record<string, string | undefined>>
      | undefined
  } = {},
): { readonly ok: boolean } {
  if (token.startsWith('ghu_')) {
    return { ok: false }
  }
  const environment = stripGhTokenEnv(options.environment)
  const executable = resolveFnoxExecutable()
  const provider = spawnSync(
    executable,
    ['provider', 'add', 'vowen', 'keychain', '--global'],
    { env: environment, encoding: 'utf8', shell: false, timeout: 10_000 },
  )
  // The provider may already exist. The write below is the authoritative
  // check and produces a concise failure if its configuration is invalid.
  void provider
  const stored = spawnSync(
    executable,
    [
      'set',
      'GH_TOKEN',
      '--global',
      '--provider',
      'vowen',
      '--key-name',
      'github-token',
    ],
    {
      env: environment,
      encoding: 'utf8',
      input: token,
      shell: false,
      timeout: 10_000,
    },
  )
  if (stored.status !== 0 || stored.error !== undefined) {
    return { ok: false }
  }
  const readback = spawnSync(executable, ['get', 'GH_TOKEN'], {
    env: environment,
    encoding: 'utf8',
    shell: false,
    timeout: 10_000,
  })
  return {
    ok:
      readback.status === 0 &&
      readback.error === undefined &&
      String(readback.stdout).trim() === token,
  }
}

export interface FnoxGhInvocation {
  readonly args: string[]
  readonly env: NodeJS.ProcessEnv
  readonly executable: string
}

export function buildFnoxGhInvocation(
  command: readonly string[],
  options: {
    readonly environment?:
      | Readonly<Record<string, string | undefined>>
      | undefined
  } = {},
): FnoxGhInvocation {
  if (command.length === 0 || command[0] !== 'gh') {
    throw new Error('fnox GitHub runner expects the gh command.')
  }
  return {
    args: ['exec', '--', ...command],
    env: stripGhTokenEnv(options.environment),
    executable: resolveFnoxExecutable(),
  }
}

export function removeGhTokenFromFnox(
  options: {
    readonly environment?:
      | Readonly<Record<string, string | undefined>>
      | undefined
  } = {},
): { readonly ok: boolean } {
  let executable: string
  try {
    executable = resolveFnoxExecutable()
  } catch {
    return { ok: false }
  }
  const environment = stripGhTokenEnv(options.environment)
  const removed = spawnSync(executable, ['remove', 'GH_TOKEN', '--global'], {
    env: environment,
    encoding: 'utf8',
    shell: false,
    timeout: 10_000,
  })
  return { ok: removed.status === 0 && removed.error === undefined }
}

export async function runWithFnoxGhCredential(
  command: readonly string[],
): Promise<{ code: number }> {
  if (command.length === 0 || command[0] !== 'gh') {
    throw new Error('fnox GitHub runner expects the gh command.')
  }
  if (!fnoxCredentialImportReadiness().ready) {
    const result = await spawn(command[0], command.slice(1), {
      env: stripGhTokenEnv(),
      shell: false,
      stdio: 'inherit',
      throws: false,
    })
    return { code: result.code ?? 1 }
  }
  const invocation = buildFnoxGhInvocation(command)
  const stored = spawnSync(invocation.executable, ['get', 'GH_TOKEN'], {
    env: invocation.env,
    encoding: 'utf8',
    shell: false,
    timeout: 10_000,
  })
  const storedToken = String(stored.stdout ?? '').trim()
  const useNativeGh =
    stored.error !== undefined ||
    stored.status !== 0 ||
    storedToken.length === 0 ||
    storedToken.startsWith('ghu_')
  const result = useNativeGh
    ? await spawn(command[0], command.slice(1), {
        env: invocation.env,
        shell: false,
        stdio: 'inherit',
        throws: false,
      })
    : await spawn(invocation.executable, invocation.args, {
        env: invocation.env,
        shell: false,
        stdio: 'inherit',
        throws: false,
      })
  return { code: result.code ?? 1 }
}
