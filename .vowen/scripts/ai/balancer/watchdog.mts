#!/usr/bin/env node
/**
 * @file Supervised health and serving checks for the AI balancer.
 *   Healthy ticks load only the liveness modules. Failed observations load
 *   recovery, which checks readiness again before retiring or reviving the
 *   proxy. The supervisor restarts the watchdog if it exits.
 *   Usage: node .vowen/scripts/ai/balancer/watchdog.mts [--once]
 */

import process from 'node:process'

import { getScriptLogger } from '../../process/script-output.mts'

import { needsRestart } from '../../balancer/liveness.mts'
import { observeBalancerReadiness } from './liveness.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'

import type { ScriptMeta } from '../../process/main/run.mts'

const logger = getScriptLogger()

/**
 * Seconds between liveness ticks. Long enough that a healthy proxy is barely
 * touched, short enough that a hang is caught within one window rather than
 * left until the next prompt.
 */
export const WATCHDOG_INTERVAL_SECONDS = 30

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms)
  })
}

/**
 * Run one serve-aware liveness tick. Answers whether the balancer is serving
 * after the tick, so a caller and a test read the same verdict the loop acts
 * on.
 */
export async function watchdogTick(): Promise<boolean> {
  const state = await observeBalancerReadiness()
  if (state === 'refreshing' || !needsRestart(state)) {
    return true
  }
  const {
    0: { ensureBalancerHealthy },
    1: { reviveViaService },
  } = await Promise.all([import('./probe.mts'), import('./service/index.mts')])
  return await ensureBalancerHealthy({ revive: reviveViaService })
}

/**
 * Loop forever, ticking every `intervalSeconds`. Never throws out of the loop:
 * a tick that fails costs one window, not the watchdog, exactly as the
 * supervisor keeps the proxy up across a single bad start.
 */
export async function runWatchdogLoop(
  options?: { readonly intervalSeconds?: number | undefined } | undefined,
): Promise<void> {
  const { intervalSeconds = WATCHDOG_INTERVAL_SECONDS } = {
    __proto__: null,
    ...options,
  } as { intervalSeconds?: number | undefined }
  // The loop is intentionally unbounded; the supervisor owns its lifecycle.
  // eslint-disable-next-line no-constant-condition
  for (;;) {
    try {
      const healthy = await watchdogTick()
      if (!healthy) {
        logger.warn(
          'ai-balancer-watchdog: proxy did not answer; retired and revived it.',
        )
      }
    } catch {
      // A tick that throws is a lost window, never a dead watchdog.
    }
    // eslint-disable-next-line no-await-in-loop -- serial poll of one endpoint
    await sleep(intervalSeconds * 1000)
  }
}

export async function main(): Promise<void> {
  if (process.argv.includes('--once')) {
    const healthy = await watchdogTick()
    if (!healthy) {
      process.exitCode = 1
    }
    return
  }
  await runWatchdogLoop()
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'supervised liveness loop that retires and revives a hung AI balancer proxy',
  help: `Usage: node .vowen/scripts/ai/balancer/watchdog.mts [flags]

  --once  run a single liveness tick and exit`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
