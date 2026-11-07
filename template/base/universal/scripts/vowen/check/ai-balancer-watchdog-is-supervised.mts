#!/usr/bin/env node
/**
 * @file Report whether the AI balancer WATCHDOG is supervised. WHY A SECOND
 *   UNIT. The proxy supervisor restarts a proxy that EXITS, but a proxy can
 *   hang: alive, holding the port, answering nothing. A hung process never
 *   exits, so the exit-triggered supervisor never reacts. The watchdog is the
 *   timer that probes and revives it, and it must itself be supervised, or the
 *   hang gap the whole subsystem exists to close stays open. Asked only when
 *   the proxy IS supervised: a checkout with no proxy supervisor is a
 *   different, louder problem the sibling check already reports, and a missing
 *   watchdog there is noise. Usage: node
 *   scripts/vowen/check/ai-balancer-watchdog-is-supervised.mts [--quiet]
 */

import { getScriptLogger } from '../process/script-output.mts'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'

import {
  serviceIsInstalled,
  watchdogIsInstalled,
} from '../ai/balancer/service.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export interface WatchdogFinding {
  readonly message: string
  readonly ok: boolean
}

/**
 * Judge the watchdog against the proxy supervisor.
 *
 * A watchdog is only expected where a proxy supervisor exists, so an
 * unsupervised checkout passes here and lets the sibling check own that report.
 */
export function judgeWatchdog(observation: {
  readonly proxySupervised: boolean
  readonly watchdogSupervised: boolean
}): WatchdogFinding {
  const { proxySupervised, watchdogSupervised } = {
    __proto__: null,
    ...observation,
  } as { proxySupervised: boolean; watchdogSupervised: boolean }
  if (!proxySupervised || watchdogSupervised) {
    return { message: 'the balancer watchdog is supervised', ok: true }
  }
  return {
    message:
      'the proxy is supervised but the watchdog is not — a hung proxy will not self-heal. Fix: pnpm run ai-balancer:service install',
    ok: false,
  }
}

export async function main(): Promise<number> {
  const quiet = process.argv.includes('--quiet')
  const finding = judgeWatchdog({
    proxySupervised: serviceIsInstalled(),
    watchdogSupervised: watchdogIsInstalled(),
  })
  if (finding.ok) {
    if (!quiet) {
      debugNs(
        'keel:check',
        '[check-ai-balancer-watchdog-is-supervised] watchdog supervised.',
      )
    }
    return 0
  }
  logger.fail(`[check-ai-balancer-watchdog-is-supervised] ${finding.message}`)
  return 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'reports whether the AI balancer watchdog is supervised alongside the proxy',
  help: `Usage: node scripts/vowen/check/ai-balancer-watchdog-is-supervised.mts [flags]

  --quiet  print nothing on success`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
