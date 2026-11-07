#!/usr/bin/env node
/**
 * @file Report whether the AI balancer proxy is supervised and serving.
 *   WHY A CHECK AND NOT A HOOK. The in-harness watchdogs cannot answer this.
 *   They run inside the harness, and the harness is what the balancer serves:
 *   when the proxy dies the model calls fail, the agent stops responding, and
 *   nothing is left running to fire a hook. A watchdog that only runs while the
 *   AI works cannot report that the AI stopped working.
 *   Supervision and serving are asked separately because they differ: a proxy
 *   can be supervised and still answer `/health` while failing every request.
 *   Usage: node scripts/vowen/check/ai-balancer-is-supervised.mts [--quiet]
 */

import { getScriptLogger } from '../process/script-output.mts'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'

import { probeServes } from '../ai/balancer/probe.mts'
import { serviceIsInstalled } from '../ai/balancer/service.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export interface SupervisionFinding {
  readonly message: string
  readonly ok: boolean
}

/**
 * Judge supervision and serving independently.
 *
 * Separate findings on purpose: "nobody is watching it" and "it answers health
 * but serves nothing" call for different operator actions, and one generic line
 * sends the reader to the wrong one.
 */
export function judgeSupervision(observation: {
  readonly installed: boolean
  readonly served: boolean
}): SupervisionFinding[] {
  const { installed, served } = {
    __proto__: null,
    ...observation,
  } as { installed: boolean; served: boolean }
  const findings: SupervisionFinding[] = []
  findings.push({
    message: installed
      ? 'a supervisor owns the balancer proxy'
      : 'no supervisor owns the balancer proxy — a death would go unrecovered until the next prompt. Fix: pnpm run ai-balancer:service install',
    ok: installed,
  })
  findings.push({
    message: served
      ? 'the proxy served a request'
      : 'the proxy served no request — it is down or not responding. Fix: pnpm run ai-balancer:service install',
    ok: served,
  })
  return findings
}

export async function main(): Promise<number> {
  const quiet = process.argv.includes('--quiet')
  const findings = judgeSupervision({
    installed: serviceIsInstalled(),
    served: (await probeServes()).served,
  })
  const failed = findings.filter(finding => !finding.ok)
  if (failed.length === 0) {
    if (!quiet) {
      debugNs(
        'keel:check',
        '[check-ai-balancer-is-supervised] supervised and serving.',
      )
    }
    return 0
  }
  for (let i = 0, { length } = failed; i < length; i += 1) {
    logger.fail(`[check-ai-balancer-is-supervised] ${failed[i]!.message}`)
  }
  return 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'reports whether the AI balancer proxy is supervised out-of-harness and actually serving',
  help: `Usage: node scripts/vowen/check/ai-balancer-is-supervised.mts [flags]

  --quiet  print nothing on success`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
