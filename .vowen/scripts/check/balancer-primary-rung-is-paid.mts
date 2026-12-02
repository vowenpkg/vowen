#!/usr/bin/env node
/*
 * @file Vowen check - the balancer's FIRST hop is a paid seat, and the policy
 *   that says so is actually called.
 *
 *   THE FAILURE THIS CATCHES. `rung-policy.mts` took free rungs off the
 *   ladder, and it worked: the failover ladder was filtered. The primary was
 *   not. The primary is read from an env pin, so the one rung that answers
 *   first was the one rung nothing checked, and a pin to a free seat served
 *   every turn without the policy ever being asked. The symptom is the
 *   operator's paid seat sitting unused while a free one answers.
 *
 *   So this asserts both halves, because either alone passes while the bug is
 *   live. The WIRING half: proxy.mts imports and calls the primary verdict, so
 *   a policy module nothing calls fails here rather than in production. The
 *   CONFIG half: the primary this environment resolves is a paid seat, so a
 *   pin to a free one fails here rather than silently.
 *
 *   Usage: node .vowen/scripts/check/balancer-primary-rung-is-paid.mts [--quiet]
 */

import { getScriptLogger } from '../process/script-output.mts'
import process from 'node:process'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { configuredRung } from '../ai/balancer/active-rung.mts'
import { isFreeRung } from '../ai/balancer/rung-policy.mts'
import { PRIMARY_PROVIDER } from '../ai/balancer/transport.mts'
import { readProxySource } from './balancer-routing-is-context-aware.mts'
import { moduleImportsName } from './training-models-respect-visibility.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export interface CheckResult {
  readonly message: string
  readonly name: string
  readonly passed: boolean
}

/**
 * The proxy imports the primary verdict from the policy module.
 */
export function checkVerdictIsImported(source: string): CheckResult {
  const wired = moduleImportsName(
    source,
    './rung-policy.mts',
    'primaryRungVerdict',
  )
  return {
    message: wired
      ? 'proxy.mts imports primaryRungVerdict'
      : 'proxy.mts does not import primaryRungVerdict from ./rung-policy.mts. ' +
        'Saw: the primary chosen without asking the policy; wanted the policy consulted before the first hop. ' +
        'Fix: import it and call it where the primary is resolved.',
    name: 'proxy.mts wires primaryRungVerdict',
    passed: wired,
  }
}

/**
 * The proxy CALLS it, rather than importing it and moving on.
 */
export function checkVerdictIsCalled(source: string): CheckResult {
  // A call site is text: importing the proxy would start a server.
  // oxlint-disable-next-line vowen/no-source-sniffing -- call-site presence
  const called = source.includes('primaryRungVerdict(')
  return {
    message: called
      ? 'proxy.mts calls primaryRungVerdict()'
      : 'proxy.mts imports primaryRungVerdict but never calls it. ' +
        'Saw: a dead import, which reads as coverage and catches nothing; wanted the call on the primary path. ' +
        'Fix: call it where the primary is resolved, before the request is forwarded.',
    name: 'proxy.mts calls primaryRungVerdict()',
    passed: called,
  }
}

/**
 * The primary this environment resolves is a paid seat.
 *
 * This is the half that fires on a stale or hand-set pin, where the code is
 * correct and the environment is not.
 */
export function checkPrimaryIsPaid(): CheckResult {
  const { effective, purpose, verdict, wireModel } = configuredRung()
  const free = isFreeRung({ primary: PRIMARY_PROVIDER, wireModel })
  if (!free) {
    return {
      message: `${PRIMARY_PROVIDER} serving ${wireModel} is a paid seat`,
      name: 'the configured primary rung is paid',
      passed: true,
    }
  }
  return {
    message:
      `AI_BALANCER_PRIMARY_PROVIDER resolves ${PRIMARY_PROVIDER} serving ${wireModel}, which is a FREE seat, ` +
      `while purpose ${purpose} requires a paid one. ` +
      `Saw: a free primary; wanted a paid seat, so the request reaches ${effective}. ` +
      'Fix: unset the pin, or point it at a provider the vowen pays for. ' +
      'Run .vowen/scripts/ai/balancer/active-rung.mts to see the active rung and why. ' +
      `Reason: ${verdict.reason}`,
    name: 'the configured primary rung is paid',
    passed: false,
  }
}

export function balancerPrimaryRungIsPaid(): {
  passed: boolean
  results: CheckResult[]
} {
  const results: CheckResult[] = [checkPrimaryIsPaid()]
  const source = readProxySource()
  if (source === undefined) {
    results.push({
      message:
        'proxy.mts not found in .vowen/scripts/ai/balancer/ or template/base/universal/. ' +
        'Saw: no source to read; wanted the balancer proxy. ' +
        'Fix: run the sync so the mirror exists.',
      name: 'the balancer proxy is readable',
      passed: false,
    })
    return { passed: false, results }
  }
  results.push(checkVerdictIsImported(source), checkVerdictIsCalled(source))
  return { passed: results.every(result => result.passed), results }
}

export async function main(): Promise<number> {
  const quiet = process.argv.includes('--quiet')
  const { passed, results } = balancerPrimaryRungIsPaid()
  if (!quiet) {
    for (let i = 0, { length } = results; i < length; i += 1) {
      const result = results[i]!
      logger.info(
        `  ${result.passed ? '✓' : '✗'} ${result.name}: ${result.message}`,
      )
    }
  }
  if (!passed) {
    if (quiet) {
      const failed = results.filter(result => !result.passed).length
      logger.error(`balancer-primary-rung-is-paid: ${failed} check(s) failed`)
    }
    return 1
  }
  if (!quiet) {
    logger.info('balancer-primary-rung-is-paid: all checks passed')
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    "verifies the balancer's first hop is a paid seat and that the primary-rung policy is actually called",
  help: `Usage: node .vowen/scripts/check/balancer-primary-rung-is-paid.mts [--quiet]

  --quiet  print only a failure summary

Asserts two halves of the same rule, because either alone passes while the bug
is live:

  wiring  proxy.mts imports AND calls primaryRungVerdict, so the primary is
          policy-checked rather than taken straight from the env pin.
  config  the primary this environment resolves is a paid seat, so a stale or
          hand-set pin to a free seat fails here rather than silently serving.

Run .vowen/scripts/ai/balancer/active-rung.mts to see the active rung and why.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
