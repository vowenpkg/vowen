/**
 * @file Npm auth for the approve flow. The staging endpoints 401 without a
 *   token, and `pnpm stage list`'s failure output parses as an EMPTY stage
 *   list, so a missing login must be repaired BEFORE anything reads the stage
 *   list. On a real terminal `npm login` owns the flow; without a TTY the
 *   registry's web-login protocol runs by hand (`npm login`'s non-TTY path
 *   bails to the legacy `Username:` prompt, which EOFs and dies in
 *   agent-driven runs — the runs `--yes` exists for).
 */

import process from 'node:process'

import { runNpmWebAuth } from '../../npm/auth/run.mts'
import { npmScratchCwd } from './shared.mts'
import { logger, runCapture } from '../shared.mts'
import { resolveNpmStageCommand } from './stage-command.mts'
import type { NpmPublishContext } from './publish-context.mts'

/**
 * Ensure local registry auth before touching the staging endpoints — they 401
 * without a token, and `pnpm stage list`'s failure output parses as an EMPTY
 * stage list, which would silently no-op the whole approve. When logged out,
 * check the same CLI used for stage operations. The web-login protocol selects
 * pnpm when its auth is available; otherwise it uses the pinned npm.
 * commands run from npmScratchCwd() — see its doc for why the temp dir is
 * the only cwd that dodges both the repo's devEngines veto and lib spawn's
 * untrusted-root PATH sanitization.
 */
export async function ensureNpmLogin(
  options?: { publishContext?: NpmPublishContext | undefined } | undefined,
): Promise<boolean> {
  const opts = { __proto__: null, ...options }
  const scratchCwd = npmScratchCwd()
  const stageCommand = resolveNpmStageCommand()
  const { code } = await runCapture(
    stageCommand.command,
    [...stageCommand.argsPrefix, 'whoami'],
    scratchCwd,
    { env: stageCommand.env },
  )
  if (code === 0) {
    return true
  }
  logger.log('Not logged in to npm — starting the shared browser login…')
  const login = await runNpmWebAuth({
    argv: ['login'],
    cwd: scratchCwd,
    env: process.env,
    platform: process.platform,
    publishContext: opts.publishContext,
  })
  if (login !== 0) {
    logger.fail(
      `npm login exited ${login}. Resolve the npm CLI authentication error shown above, then retry.`,
    )
    return false
  }
  return true
}
