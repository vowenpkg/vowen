#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'

import { submitBoundOtpOrAttend, withBrowserTask } from '../../../bridge.mts'
import type { BrowserTask } from '../../../bridge.mts'
import { getScriptArgs } from '../../../../../process/script-output.mts'
import { isMainModule } from '../../../../../process/is-main-module.mts'
import { runMain } from '../../../../../process/main/run.mts'
import type { ScriptMeta } from '../../../../../process/main/run.mts'

export interface GitHubBrowserDependencies {
  withTask: typeof withBrowserTask
}

const DEFAULT_DEPENDENCIES: GitHubBrowserDependencies = {
  withTask: withBrowserTask,
}

export interface GitHubBrowserConfig {
  readonly org?: string | undefined
  readonly targetUrl: string
}

export async function ensureGitHubBrowserAuthentication(
  task: BrowserTask,
  options: { expectedUrl?: string | undefined } = {},
) {
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    const observation = await task.observe()
    if (
      observation.authenticated &&
      (options.expectedUrl === undefined ||
        observation.url === options.expectedUrl)
    ) {
      return observation
    }
    const advanced = await task.action('github.advance-auth')
    if (advanced['action'] !== 'clicked') {
      const otp = await submitBoundOtpOrAttend(task)
      const challenge = advanced['challenge'] ?? otp['challenge']
      if (typeof challenge === 'string' && challenge !== 'otp') {
        const help = await task.help(
          'Complete the visible GitHub sign-in challenge in the browser window. Enter any verification code there; six digits submit automatically.',
          Math.max(1, deadline - Date.now()),
        )
        if (help.outcome !== 'completed') {
          throw new Error(`GitHub authentication ${help.outcome}`)
        }
      }
    }
    await sleep(Math.min(500, Math.max(0, deadline - Date.now())))
  }
  throw new Error(
    'GitHub authentication timed out. Where: owned browser target. Saw no verified target before the deadline; wanted authenticated access. Fix: complete the displayed sign-in challenge and retry.',
  )
}

export function parseGitHubBrowserArgs(
  argv: readonly string[],
): GitHubBrowserConfig {
  const { positionals, values } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: { org: { type: 'string' } },
    strict: true,
  })
  if (positionals.length !== 1) {
    throw new Error(
      `GitHub browser target is missing. Where: github:browser arguments. Saw: ${positionals.length} target URLs; wanted exactly one. Fix: run \`pnpm run github:browser https://github.com/owner/repo/settings\`.`,
    )
  }
  return { org: values.org, targetUrl: positionals[0]! }
}

export async function openAuthenticatedGitHubTarget(
  config: GitHubBrowserConfig,
  options: { dependencies?: GitHubBrowserDependencies | undefined } = {},
): Promise<{ authenticated: boolean; url: string }> {
  const dependencies = options.dependencies ?? DEFAULT_DEPENDENCIES
  return await dependencies.withTask(
    { targetUrl: config.targetUrl, taskName: 'github-authenticated-target' },
    async task => {
      let observation = await ensureGitHubBrowserAuthentication(task, {
        expectedUrl: config.targetUrl,
      })
      for (;;) {
        const { outcome } = await task.help(
          'Use the authenticated GitHub target. Choose Completed only after the requested task is complete.',
        )
        if (outcome === 'cancelled' || outcome === 'timed_out') {
          throw new Error(`GitHub target task ${outcome}`)
        }
        observation = await task.observe()
        if (!observation.authenticated) {
          throw new Error(
            'GitHub authentication was lost. Where: Agent Window. Saw: no authenticated GitHub identity after help; wanted the same authenticated target. Fix: rerun github:browser and complete sign-in before the target task.',
          )
        }
        if (outcome === 'completed') {
          break
        }
      }
      return { __proto__: null, authenticated: true, url: observation.url }
    },
  )
}

async function main() {
  return {
    __proto__: null,
    data: await openAuthenticatedGitHubTarget(
      parseGitHubBrowserArgs(getScriptArgs()),
    ),
    exitCode: 0,
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'opens a GitHub target in a named Agent Window through the local browser bridge',
  help: 'Usage: pnpm run github:browser <https://github.com/path> [--org <owner>]',
  json: 'result',
}
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
