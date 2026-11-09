import { parseArgs } from 'node:util'
import { spawn } from 'node:child_process'
import { isSpawnError } from '@fleet/lib-stable/process/spawn/errors'

import { withBrowserTask } from '../../ai/browser/bridge.mts'
import type { BrowserTask } from '../../ai/browser/bridge.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import {
  getScriptArgs,
  getScriptLogger,
  scriptStdio,
} from '../../process/script-output.mts'
import type { ScriptResult } from '../../process/script-result.mts'

export interface DepotBrowserAuthOptions {
  organization?: string | undefined
  timeoutMs?: number | undefined
}

export type DepotBrowserAuthResult =
  | { status: 'authenticated'; organizationId: string; url: string }
  | {
      status: 'closed' | 'timeout' | 'unexpected-origin' | 'browser-error'
      message: string
    }

export type DepotCliLoginResult =
  | { status: 'unavailable' }
  | { code: number; status: 'completed' }

export type DepotAuthCommandResult =
  | (DepotBrowserAuthResult & { method: 'browser' })
  | { method: 'cli'; status: 'authenticated' }

export interface DepotAuthDependencies {
  runCliLogin: (options: DepotCliLoginOptions) => Promise<DepotCliLoginResult>
  withBrowserTask: typeof withBrowserTask
}

export interface DepotCliLoginOptions {
  readonly spawnCommand?: typeof spawn | undefined
  readonly timeoutMs?: number | undefined
}

const DEFAULT_DEPENDENCIES: DepotAuthDependencies = {
  runCliLogin: runDepotCliLogin,
  withBrowserTask,
}

const DEPOT_ORIGIN = 'https://depot.dev'
const DEPOT_ORGS_URL = `${DEPOT_ORIGIN}/orgs`
const DEPOT_AUTH_SUCCESS_BUDGET_MS = 300_000

async function runDepotCommand(
  spawnCommand: typeof spawn,
  timeoutMs: number | undefined,
): Promise<{ code: number | null }> {
  return await new Promise((resolve, reject) => {
    const child = spawnCommand('depot', ['login'], {
      stdio: scriptStdio('inherit'),
    })
    const timer = setTimeout(
      () => child.kill('SIGTERM'),
      timeoutMs ?? DEPOT_AUTH_SUCCESS_BUDGET_MS,
    )
    child.once('error', error => {
      clearTimeout(timer)
      reject(error)
    })
    child.once('close', code => {
      clearTimeout(timer)
      resolve({ code })
    })
  })
}

export async function runDepotCliLogin(
  options: DepotCliLoginOptions = {},
): Promise<DepotCliLoginResult> {
  const config = { __proto__: null, ...options } as DepotCliLoginOptions
  try {
    const result = await runDepotCommand(
      config.spawnCommand ?? spawn,
      config.timeoutMs,
    )
    return {
      code: result.code ?? 1,
      status: 'completed',
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { status: 'unavailable' }
    }
    if (!isSpawnError(error)) {
      throw error
    }
    if (typeof error.code === 'number') {
      return { code: error.code, status: 'completed' }
    }
    throw error
  }
}

function authTimeout(config: DepotBrowserAuthOptions): number {
  const opts = { __proto__: null, ...config } as typeof config
  const timeout = opts.timeoutMs ?? DEPOT_AUTH_SUCCESS_BUDGET_MS
  if (
    !Number.isSafeInteger(timeout) ||
    timeout <= 0 ||
    timeout > DEPOT_AUTH_SUCCESS_BUDGET_MS
  ) {
    throw new RangeError(
      `Depot sign-in timeout must be an integer from 1 to ${DEPOT_AUTH_SUCCESS_BUDGET_MS} milliseconds.`,
    )
  }
  return timeout
}

function authFailure(
  status: Exclude<DepotBrowserAuthResult['status'], 'authenticated'>,
): DepotBrowserAuthResult {
  const messages = {
    closed:
      'Depot sign-in stopped because the browser page closed. Reopen the controlled browser and retry.',
    timeout:
      'Depot sign-in timed out before an authenticated organization page appeared. Complete sign-in and organization selection in the controlled browser, then retry.',
    'unexpected-origin':
      'Depot sign-in reached an unapproved origin. Expected depot.dev or signin.depot.dev. Inspect the browser redirect before retrying.',
    'browser-error':
      'Depot sign-in could not inspect the controlled browser. Expected an accessible Depot page. Check the browser session and retry.',
  }
  return { status, message: messages[status] }
}

function parseDepotAuthResult(
  value: Record<string, unknown>,
): DepotBrowserAuthResult | undefined {
  if (value['status'] === 'unexpected-origin') {
    return authFailure('unexpected-origin')
  }
  if (
    value['status'] === 'authenticated' &&
    typeof value['organizationId'] === 'string' &&
    typeof value['url'] === 'string'
  ) {
    return {
      organizationId: value['organizationId'],
      status: 'authenticated',
      url: value['url'],
    }
  }
  return undefined
}

export async function driveDepotBrowserAuth(
  task: BrowserTask,
  options: DepotBrowserAuthOptions = {},
): Promise<DepotBrowserAuthResult> {
  const timeout = authTimeout(options)
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const advanced = await task.action('depot.auth.advance', {
      organization: options.organization ?? '',
    })
    if (advanced['status'] === 'unexpected-origin') {
      return authFailure('unexpected-origin')
    }
    const challenge = advanced['challenge']
    if (typeof challenge === 'string') {
      const help = await task.help(
        challenge === 'login'
          ? 'Complete Depot sign-in in the task window. The automation will select the expected organization and verify the resulting page.'
          : `Complete the Depot ${challenge} challenge in the task window.`,
        Math.max(1, deadline - Date.now()),
      )
      if (help.outcome === 'timed_out') {
        return authFailure('timeout')
      }
      if (help.outcome === 'cancelled') {
        return authFailure('closed')
      }
      continue
    }
    const observed = parseDepotAuthResult(
      await task.action('depot.auth.observe'),
    )
    if (observed && observed.status === 'authenticated') {
      return options.organization === undefined ||
        observed.organizationId === options.organization
        ? observed
        : authFailure('browser-error')
    }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  return authFailure('timeout')
}

export async function main(
  argv: readonly string[],
  options: { dependencies?: DepotAuthDependencies | undefined } = {},
): Promise<ScriptResult> {
  const dependencies = options.dependencies ?? DEFAULT_DEPENDENCIES
  parseArgs({
    args: [...argv],
    options: {
      json: { type: 'boolean' },
    },
    strict: true,
    allowPositionals: false,
  })
  const timeoutMs = authTimeout({})
  const logger = getScriptLogger()
  const cliLogin = await dependencies.runCliLogin({ timeoutMs })
  if (cliLogin.status === 'completed' && cliLogin.code !== 0) {
    const data = {
      __proto__: null,
      code: cliLogin.code,
      status: 'cli-error',
    }
    logger.error(
      `Depot CLI login failed. Where: depot login. Saw: exit code ${cliLogin.code}; wanted an authenticated Depot CLI session. Fix: resolve the CLI error and retry. Browser sign-in did not start.`,
    )
    return { data, exitCode: 1 }
  }
  let data: DepotAuthCommandResult
  if (cliLogin.status === 'completed') {
    data = { method: 'cli', status: 'authenticated' }
  } else {
    try {
      const browserResult = await dependencies.withBrowserTask(
        {
          authCommand: 'depot:auth login',
          targetUrl: DEPOT_ORGS_URL,
          taskName: 'depot-auth',
        },
        async task => await driveDepotBrowserAuth(task, { timeoutMs }),
      )
      data = { ...browserResult, method: 'browser' }
    } catch {
      data = {
        ...authFailure('browser-error'),
        method: 'browser',
      }
    }
  }
  if (data.status !== 'authenticated') {
    logger.error(data.message)
  }
  return { exitCode: data.status === 'authenticated' ? 0 : 1, data }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'Open controlled Depot sign-in and verify an authenticated organization page',
  help: `Usage: pnpm run depot:auth [--json]

Wait up to five minutes for human sign-in in an attended task window.
Credentials and verification codes stay in the browser. The driver does not approve grants.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(getScriptArgs()), SCRIPT_META)
}
