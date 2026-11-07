import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import {
  getEnvValue,
  safeProcessEnv,
} from '@fleet/lib-stable/env/rewire'
import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { isWin32 } from '@fleet/lib-stable/constants/platform'

import { resolveSockeyeExecutable } from '../ci/local/credentials.mts'
import { REPO_ROOT } from '../paths.mts'
import { resolveDefaultBranch } from '../doctor/git/probes.mts'
import { gitSync } from '../git/exec.mts'
import { scriptStdio } from '../process/script-output.mts'

export interface CredentialSetupDependencies {
  checkout(): string | undefined
  exists(file: string): boolean
  realpath(file: string): string
  origin(directory: string): string | undefined
  published(directory: string): boolean
  terminal(): boolean
  setup(
    directory: string,
    name: string,
    bindingId: string,
    source?: 'one-password' | undefined,
  ): Promise<number>
}

export interface CredentialImporterOptions {
  readonly dependencies?: CredentialSetupDependencies | undefined
  readonly source?: 'one-password' | undefined
}

export const DEFAULT_CREDENTIAL_SETUP_DEPENDENCIES: CredentialSetupDependencies =
  {
    checkout: () => getEnvValue('KEEL_SOCKEYE_CHECKOUT'),
    exists: existsSync,
    origin(directory) {
      const result = gitSync(['config', '--get', 'remote.origin.url'], {
        cwd: directory,
      })
      return result.status === 0 ? String(result.stdout).trim() : undefined
    },
    published(directory) {
      const branch = resolveDefaultBranch(directory)
      const options = { cwd: directory }
      const status = gitSync(
        ['status', '--porcelain=v1', '--untracked-files=normal'],
        options,
      )
      const head = gitSync(['rev-parse', 'HEAD'], options)
      const origin = gitSync(
        ['rev-parse', `refs/remotes/origin/${branch}`],
        options,
      )
      return (
        status.status === 0 &&
        String(status.stdout).trim() === '' &&
        head.status === 0 &&
        origin.status === 0 &&
        /^[a-f0-9]{40,64}$/u.test(String(head.stdout).trim()) &&
        String(head.stdout).trim() === String(origin.stdout).trim()
      )
    },
    realpath: realpathSync,
    async setup(directory, name, bindingId, source) {
      const result = await spawn(
        'pnpm',
        [
          'run',
          'setup:credential',
          name,
          '--binding',
          bindingId,
          ...(source ? ['--source', source] : []),
        ],
        {
          cwd: directory,
          shell: isWin32(),
          stdio: scriptStdio('inherit'),
        },
      )
      return result.code
    },
    terminal: () => Boolean(process.stdin.isTTY && process.stdout.isTTY),
  }

export function resolveCredentialSetupCheckout(
  dependencies: CredentialSetupDependencies,
): string {
  const configured = dependencies.checkout()
  if (
    !configured ||
    !path.isAbsolute(configured) ||
    !dependencies.exists(configured)
  ) {
    throw new Error(
      'Local CI secret setup cannot find Sockeye. KEEL_SOCKEYE_CHECKOUT must name an existing absolute checkout path. Set it to your example-org/sockeye checkout and retry.',
    )
  }
  const directory = dependencies.realpath(configured)
  const origin = dependencies.origin(directory)
  if (
    !origin ||
    // Accept GitHub HTTPS, SCP-style SSH, or SSH URLs for the exact repository.
    !/^(?:git@github\.com:|https:\/\/github\.com\/|ssh:\/\/git@github\.com\/)example-org\/sockeye(?:\.git)?\/?$/iu.test(
      origin,
    )
  ) {
    throw new Error(
      'Local CI secret setup rejected the checkout origin. Expected example-org/sockeye on github.com. Select the trusted Sockeye checkout with KEEL_SOCKEYE_CHECKOUT.',
    )
  }
  if (
    !dependencies.exists(
      path.join(directory, 'scripts/repo/setup-credential.mts'),
    )
  ) {
    throw new Error(
      'Local CI secret setup is missing the Sockeye setup script. Expected scripts/repo/setup-credential.mts in the configured checkout. Update the Sockeye checkout and retry.',
    )
  }
  if (!dependencies.published(directory)) {
    throw new Error(
      'Credential setup rejected mutable source. Where: configured Sockeye checkout. Saw local changes or an unpublished revision; wanted a clean checkout at its fetched default-branch revision. Fix: land and verify Sockeye before attended setup.',
    )
  }
  return directory
}

export function credentialImporter(
  options: CredentialImporterOptions = {},
): (environment: string, bindingId: string) => Promise<number> {
  const dependencies =
    options.dependencies ?? DEFAULT_CREDENTIAL_SETUP_DEPENDENCIES
  const { source } = options
  if (!dependencies.terminal()) {
    throw new Error(
      'Credential setup requires a foreground terminal. Where: setup:credentials. Saw redirected input or output; wanted attended setup. Fix: run the command in your terminal.',
    )
  }
  const directory = resolveCredentialSetupCheckout(dependencies)
  return async (environment, bindingId) =>
    await dependencies.setup(directory, environment, bindingId, source)
}

export async function verifyImportedCredential(
  environment: string,
  bindingId: string,
): Promise<number> {
  const executable = resolveSockeyeExecutable(REPO_ROOT, safeProcessEnv() ?? {})
  const result = await spawn(
    executable,
    ['verify', environment, '--binding', bindingId],
    {
      stdio: scriptStdio('inherit'),
    },
  )
  return result.code ?? 1
}
