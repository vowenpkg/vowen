import { parseArgs } from 'node:util'
import { sleep } from '../../promises/timers.mts'
import { inspectCratesBrowserCredential } from './browser/credential.mts'
import {
  cratesPage,
  handoffForCratesSignIn,
  issueAndStoreCratesToken,
  configureTrustedPublisherInPage,
} from './browser/browse.mts'
import { REPO_ROOT } from '../../paths.mts'
import { withBrowseTask } from '../../browser/browse/task.mts'
import type { BrowseTask } from '../../browser/browse/task.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import { getScriptArgs, getScriptLogger } from '../../process/script-output.mts'
import type { ScriptResult } from '../../process/script-result.mts'

export const CRATES_IO_TOKEN_URL = 'https://crates.io/settings/tokens/new'
export const CRATES_IO_AUTH_TIMEOUT_MS = 300_000
export const CRATES_IO_WORKFLOW_FILENAME = 'publish-cargo.yml'
export const CRATES_IO_ENVIRONMENT_NAME = 'publish:cargo'
export const CRATES_IO_REPOSITORY_OWNER = 'example-org'

export interface CratesIoBrowserAuthOptions {
  timeoutMs?: number | undefined
}

export type CratesIoBrowserAuthResult =
  | { status: 'authenticated'; url: string }
  | { status: 'closed' | 'timeout' | 'browser-error'; message: string }

function cratesHandoffFailure(
  outcome: string | undefined,
): CratesIoBrowserAuthResult | undefined {
  if (outcome === 'timeout') {
    return {
      message: 'crates.io token setup timed out. Retry the browser bootstrap.',
      status: 'timeout',
    }
  }
  if (outcome === 'closed' || outcome === 'cancelled') {
    return {
      message:
        'crates.io token setup was cancelled. Retry the browser bootstrap.',
      status: 'closed',
    }
  }
  return undefined
}

function authTimeout(config: { timeoutMs?: number | undefined }): number {
  const timeout = config.timeoutMs ?? CRATES_IO_AUTH_TIMEOUT_MS
  if (
    !Number.isSafeInteger(timeout) ||
    timeout <= 0 ||
    timeout > CRATES_IO_AUTH_TIMEOUT_MS
  ) {
    throw new RangeError(
      `crates.io sign-in timeout must be an integer from 1 to ${CRATES_IO_AUTH_TIMEOUT_MS} milliseconds.`,
    )
  }
  return timeout
}

export async function bootstrapCratesIoBrowserAuth(
  task: BrowseTask,
  crates: readonly string[],
  options: CratesIoBrowserAuthOptions = {},
): Promise<CratesIoBrowserAuthResult> {
  const timeout = authTimeout(options)
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const page = await cratesPage(task)
    const origin = page.origin
    if (origin !== 'https://crates.io' && origin !== 'https://github.com') {
      return {
        status: 'browser-error',
        message: 'crates.io authentication navigated outside approved origins.',
      }
    }
    const challenge =
      page.challenge === 'token' &&
      origin === 'https://crates.io' &&
      page.tokenPage
        ? 'token'
        : page.challenge === 'human'
          ? 'human'
          : undefined
    if (challenge === 'token') {
      return (await issueAndStoreCratesToken(task, crates))
        ? { status: 'authenticated', url: CRATES_IO_TOKEN_URL }
        : {
            status: 'browser-error',
            message:
              'crates.io token bootstrap did not confirm secure credential storage.',
          }
    }
    const handoffOutcome = await handoffForCratesSignIn(
      task,
      Math.max(1, deadline - Date.now()),
    )
    const failure = cratesHandoffFailure(handoffOutcome)
    if (failure) {
      return failure
    }
    await sleep(Math.min(500, Math.max(0, deadline - Date.now())))
  }
  return {
    message: 'crates.io authentication timed out before token setup completed.',
    status: 'timeout',
  }
}

export interface CratesIoConfigurePublisherOptions {
  // The repo the OIDC claim names; defaults to the crate name with the vowen
  // helper suffixes (`-hook`, `-helper`, `-core`, `-stub`, `-producer`,
  // `-decmpfs`) removed, so `ajar-hook` configures `example-org/ajar`.
  environmentName?: string | undefined
  repositoryName?: string | undefined
  workflowFilename?: string | undefined
}

export type CratesIoConfigurePublisherResult =
  | { status: 'configured'; crate: string }
  | { status: 'browser-error'; message: string }

export function repositoryNameForCrate(crate: string): string {
  return crate.replace(/-(?:core|decmpfs|helper|hook|producer|stub)$/u, '')
}

/**
 * Drive the trusted-publisher configure action through an open Browse task.
 * Split from main() so tests can hand in a mock task, mirroring
 * {@link bootstrapCratesIoBrowserAuth}.
 */
export async function configureCratesIoTrustedPublisher(
  task: BrowseTask,
  crate: string,
  options: CratesIoConfigurePublisherOptions = {},
): Promise<CratesIoConfigurePublisherResult> {
  const config = {
    __proto__: null,
    ...options,
  } as CratesIoConfigurePublisherOptions
  const configured = await configureTrustedPublisherInPage(task, {
    crate,
    environmentName: config.environmentName ?? CRATES_IO_ENVIRONMENT_NAME,
    repositoryName: config.repositoryName ?? repositoryNameForCrate(crate),
    repositoryOwner: CRATES_IO_REPOSITORY_OWNER,
    workflowFilename: config.workflowFilename ?? CRATES_IO_WORKFLOW_FILENAME,
  })
  return configured
    ? { status: 'configured', crate }
    : {
        status: 'browser-error',
        message:
          'crates.io did not confirm the trusted-publisher configuration.',
      }
}

export async function main(argv: readonly string[]): Promise<ScriptResult> {
  const parsed = parseArgs({
    args: [...argv],
    options: {
      'configure-publisher': { type: 'string' },
      environment: { type: 'string' },
      json: { type: 'boolean' },
      repo: { type: 'string' },
      workflow: { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  })
  const logger = getScriptLogger()
  const configureCrate = parsed.values['configure-publisher']
  if (configureCrate) {
    let data: CratesIoConfigurePublisherResult = {
      message: 'crates.io trusted-publisher configuration failed.',
      status: 'browser-error',
    }
    try {
      const crate = configureCrate
      const targetUrl = `https://crates.io/crates/${encodeURIComponent(crate)}/settings`
      data = await withBrowseTask(
        {
          allowedOrigins: ['https://crates.io', 'https://github.com'],
          group: 'cargo/auth',
          targetUrl,
        },
        async task =>
          await configureCratesIoTrustedPublisher(task, crate, {
            environmentName: parsed.values['environment'],
            repositoryName: parsed.values['repo'],
            workflowFilename: parsed.values['workflow'],
          }),
      )
    } catch {}
    if (data.status === 'configured') {
      logger.log(
        `crates.io trusted publisher configured for ${data.crate} ` +
          `(${CRATES_IO_REPOSITORY_OWNER}, ${parsed.values['workflow'] ?? CRATES_IO_WORKFLOW_FILENAME}, ` +
          `environment ${parsed.values['environment'] ?? CRATES_IO_ENVIRONMENT_NAME}).`,
      )
    } else {
      logger.error(data.message)
    }
    return { data, exitCode: data.status === 'configured' ? 0 : 1 }
  }
  const timeoutMs = authTimeout({})
  let data: CratesIoBrowserAuthResult = {
    message: 'crates.io browser bootstrap failed.',
    status: 'browser-error',
  }
  try {
    const existing = await inspectCratesBrowserCredential(REPO_ROOT)
    data =
      existing.state === 'authenticated'
        ? { status: 'authenticated', url: CRATES_IO_TOKEN_URL }
        : await withBrowseTask(
            {
              allowedOrigins: ['https://crates.io', 'https://github.com'],
              group: 'cargo/auth',
              targetUrl: CRATES_IO_TOKEN_URL,
            },
            async task =>
              await bootstrapCratesIoBrowserAuth(task, existing.crates, {
                timeoutMs,
              }),
          )
  } catch {}
  if (data.status === 'authenticated') {
    logger.log(
      'crates.io authentication is present in the local cargo credential store.',
    )
  } else {
    logger.error(data.message)
  }
  return { data, exitCode: data.status === 'authenticated' ? 0 : 1 }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'open the attended crates.io token bootstrap page',
  help: `Usage: pnpm run crates:auth [--json]
       pnpm run crates:auth --configure-publisher <crate> [--repo <name>] [--environment <name>] [--workflow <file.yml>]`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(getScriptArgs()), SCRIPT_META)
}
