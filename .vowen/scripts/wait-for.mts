#!/usr/bin/env node
/*
 * @file One blocking call an agent makes instead of a `sleep` loop. It polls a
 *   named condition on a decaying interval and returns the moment the
 *   condition holds. See docs/vowen/agents.md/long-running-tasks.md.
 */

import { gitSync } from './git/exec.mts'
import { REPO_ROOT } from './paths.mts'
import { isMainModule } from './process/is-main-module.mts'
import { pollWithDecay } from './process/poll-with-decay.mts'
import { runMain } from './process/main/run.mts'
import { getScriptArgs, getScriptLogger } from './process/script-output.mts'
import { splitLines } from './strings/lines.mts'

import type { ScriptMeta } from './process/main/run.mts'

const logger = getScriptLogger()

const SCRIPT_META: ScriptMeta = {
  describe: 'Block until a named repository condition holds.',
  help: 'Usage: node .vowen/scripts/wait-for.mts <index-clean|tree-clean|no-peer-staged> [--budget <seconds>] [--json]',
  json: 'result',
}

/**
 * Seconds a wait runs before it reports a timeout.
 */
export const DEFAULT_BUDGET_SECONDS = 300

export type WaitCondition = 'index-clean' | 'no-peer-staged' | 'tree-clean'

/**
 * The conditions this script knows how to wait on.
 */
export const WAIT_CONDITIONS: readonly WaitCondition[] = [
  'index-clean',
  'no-peer-staged',
  'tree-clean',
]

/**
 * True when `value` names a condition this script can wait on.
 */
export function isWaitCondition(value: string): value is WaitCondition {
  return (WAIT_CONDITIONS as readonly string[]).includes(value)
}

/**
 * The budget in milliseconds from `--budget <seconds>`, or the default.
 */
export function parseBudgetMs(
  args: readonly string[],
  options?: { defaultSeconds?: number | undefined } | undefined,
): number {
  const opts = { __proto__: null, ...options } as typeof options
  const defaultSeconds = opts?.defaultSeconds ?? DEFAULT_BUDGET_SECONDS
  const at = args.indexOf('--budget')
  if (at === -1) {
    return defaultSeconds * 1000
  }
  const seconds = Number(args[at + 1])
  return Number.isFinite(seconds) && seconds > 0
    ? seconds * 1000
    : defaultSeconds * 1000
}

/**
 * The porcelain status lines for `repoRoot`, one entry per changed path.
 */
export function readStatusLines(repoRoot: string): string[] {
  const result = gitSync(['status', '--porcelain'], { cwd: repoRoot })
  return splitLines(String(result.stdout ?? '')).filter(
    line => line.trim() !== '',
  )
}

/**
 * True when `condition` holds for these porcelain status lines. Pure, so every
 * verdict is testable from a fixture.
 */
export function conditionHolds(
  condition: WaitCondition,
  statusLines: readonly string[],
): boolean {
  if (condition === 'tree-clean') {
    return statusLines.length === 0
  }
  // Column 1 carries the index state; `?` is untracked, not staged.
  return !statusLines.some(line => line[0] !== ' ' && line[0] !== '?')
}

export async function runWaitFor(): Promise<number> {
  const args = getScriptArgs()
  const json = args.includes('--json')
  const condition = args.find(arg => isWaitCondition(arg))
  if (!condition) {
    logger.error('Wait condition is missing or unknown.')
    logger.error('Where: .vowen/scripts/wait-for.mts')
    logger.error(`Saw: ${args.join(' ') || '(no arguments)'}`)
    logger.error(`Fix: name one of ${WAIT_CONDITIONS.join(', ')}`)
    return 1
  }
  const budgetMs = parseBudgetMs(args)
  const outcome = await pollWithDecay(
    async () =>
      conditionHolds(condition, readStatusLines(REPO_ROOT)) ? true : undefined,
    {
      budgetMs,
      onFirstWait: () => {
        if (!json) {
          logger.log(`Waiting for ${condition}...`)
        }
      },
      sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    },
  )
  if (json) {
    logger.log(
      JSON.stringify({
        __proto__: null,
        attempts: outcome.attempts,
        condition,
        elapsedMs: outcome.elapsedMs,
        timedOut: outcome.timedOut,
      }),
    )
  } else if (outcome.timedOut) {
    logger.error(`Timed out waiting for ${condition}.`)
    logger.error('Where: the repository working tree')
    logger.error(`Saw: the condition still false after ${budgetMs}ms`)
    logger.error(
      'Fix: land the outstanding paths - `node .vowen/scripts/land.mts --commit`',
    )
  } else {
    logger.log(`${condition} after ${outcome.elapsedMs}ms.`)
  }
  return outcome.timedOut ? 1 : 0
}

if (isMainModule(import.meta.url)) {
  void (async () => {
    await runMain(runWaitFor, SCRIPT_META)
  })()
}
