import path from 'node:path'
import { existsSync } from 'node:fs'

import { isCI } from '@fleet/lib-stable/env/ci'
import { errorMessage } from '@fleet/lib-stable/errors/message'

import {
  DEFAULT_CREDENTIAL_SETUP_DEPENDENCIES,
  resolveCredentialSetupCheckout,
} from '../auth/setup.mts'
import type { CredentialSetupDependencies } from '../auth/setup.mts'
import { resolveEcosystemOptions } from './ecosystems.mts'
import type {
  EcosystemStepOptions,
  EcosystemStepResult,
} from './ecosystems.mts'

export interface SockeyeReleaseSetupOptions extends EcosystemStepOptions {
  readonly ci?: boolean | undefined
  readonly checkoutDependencies?: CredentialSetupDependencies | undefined
}

export async function setupSockeyeRelease(
  options: SockeyeReleaseSetupOptions = {},
): Promise<EcosystemStepResult> {
  const { platform, repoRoot, runCommand, logger } =
    resolveEcosystemOptions(options)
  if (platform !== 'darwin' || (options.ci ?? isCI())) {
    return {
      ok: true,
      skipped: true,
      reason: 'Sockeye installation applies to macOS developer machines.',
    }
  }
  try {
    const dependencies = options.checkoutDependencies ?? {
      ...DEFAULT_CREDENTIAL_SETUP_DEPENDENCIES,
      checkout() {
        return (
          DEFAULT_CREDENTIAL_SETUP_DEPENDENCIES.checkout() ??
          (existsSync(path.join(repoRoot, 'scripts/repo/setup-sockeye.mts'))
            ? repoRoot
            : path.resolve(repoRoot, '..', 'sockeye'))
        )
      },
    }
    const checkout = resolveCredentialSetupCheckout(dependencies)
    if (
      !dependencies.exists(
        path.join(checkout, 'scripts/repo/setup-sockeye.mts'),
      )
    ) {
      throw new Error(
        'Sockeye installer is missing. Where: trusted checkout. Wanted scripts/repo/setup-sockeye.mts. Fix: update KEEL_SOCKEYE_CHECKOUT to the published Sockeye checkout.',
      )
    }
    // keel-owned tools are evergreen: install the latest verified release without soak.
    const result = await runCommand(
      'pnpm',
      ['run', 'setup:sockeye', '--release', 'latest'],
      { cwd: checkout },
    )
    return { ok: result.exitCode === 0, skipped: false }
  } catch (error) {
    const reason = errorMessage(error)
    logger.warn(reason)
    return { ok: false, skipped: false, reason }
  }
}
