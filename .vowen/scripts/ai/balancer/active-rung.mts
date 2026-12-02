#!/usr/bin/env node
/*
 * @file Answer "which rung is the balancer using, and why" without reading
 *   code.
 *
 *   THE FAILURE THIS PREVENTS. A balancer pinned to one offload seat served
 *   every turn for eight days while the operator believed their paid Anthropic
 *   key was in use. Nothing was wrong with the key, the helper, or the policy
 *   module: the pin lived in the environment of a long-lived process, the only
 *   record of the choice was a log line in a temp file, and the process itself
 *   had been started from a checkout that no longer existed. None of that is
 *   visible from the source tree, so reading the source could not have found
 *   it.
 *
 *   So this reports two things side by side: the rung the CURRENT code and
 *   environment would choose, and the rung the RUNNING process is actually
 *   pinned to. When they disagree, the running process is stale and the fix is
 *   a restart, which is exactly the case the source tree cannot show.
 *
 *   Usage: node .vowen/scripts/ai/balancer/active-rung.mts [--model <id>] [--json]
 */

import { getEnvValue } from '../../paths/runtime.mts'
import { existsSync } from 'node:fs'
import process from 'node:process'

import { getScriptLogger } from '../../process/script-output.mts'
import { spawn } from '../../process/child-process.mts'

import { FLOOR_MODEL } from '../../lib/known-models.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { PROVIDER_ANTHROPIC } from '../../spend/offload.mts'
import { runMain } from '../../process/main/run.mts'

import { buildFailoverLadder } from './failover/index.mts'
import { mapToPrimaryModel } from './routing.mts'
import {
  declaredPurpose,
  filterLadderForPurpose,
  isFreeRung,
  primaryRungVerdict,
  PURPOSE_ENV,
} from './rung-policy.mts'
import { PRIMARY_PROVIDER, PROVIDER_UPSTREAMS } from './transport.mts'

import type { ScriptMeta } from '../../process/main/run.mts'

const logger = getScriptLogger()

/**
 * The port the balancer listens on, matching probe.mts.
 */
export const BALANCER_PORT = 7778

/**
 * The model the report resolves for when the caller names none. Matches the
 * proxy's own failover default, so the report describes the same routing the
 * proxy would perform.
 */
export const DEFAULT_REPORT_MODEL = FLOOR_MODEL

/**
 * The environment pin that selects the primary provider.
 */
export const PRIMARY_ENV = 'AI_BALANCER_PRIMARY_PROVIDER'

/**
 * What the running proxy process is, when one is listening.
 */
export interface RunningProxy {
  readonly cwd: string | undefined
  readonly cwdExists: boolean
  readonly pid: number
  readonly pinnedPrimary: string | undefined
  readonly startedAt: string | undefined
}

/**
 * One line of stdout from a helper command, or the empty string when the
 * command is unavailable. Inspecting the host's own process table is
 * best-effort: a report that cannot see the running proxy still reports the
 * configured rung, which is the half the source tree does own.
 */
export async function readCommand(
  command: string,
  args: readonly string[],
): Promise<string> {
  try {
    const result = await spawn(command, [...args], {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const { stdout } = result as { stdout?: unknown | undefined }
    if (typeof stdout === 'string') {
      return stdout
    }
    return stdout instanceof Uint8Array
      ? Buffer.from(stdout).toString('utf8')
      : ''
  } catch {
    return ''
  }
}

/**
 * The pid listening on the balancer port, if any.
 */
export interface ListeningPidOptions {
  port?: number | undefined
}

export async function listeningPid(
  options?: ListeningPidOptions | undefined,
): Promise<number | undefined> {
  const port =
    (options as ListeningPidOptions | undefined)?.port ?? BALANCER_PORT
  const out = await readCommand('lsof', [
    '-nP',
    `-iTCP:${port}`,
    '-sTCP:LISTEN',
    '-t',
  ])
  const first = out.split(/\r?\n/)[0]?.trim()
  if (!first) {
    return undefined
  }
  const pid = Number.parseInt(first, 10)
  return Number.isFinite(pid) ? pid : undefined
}

/**
 * The primary pin recorded in a process environment dump.
 *
 * Reads only the one variable this report is about. Everything else in that
 * dump is the operator's private environment and is never surfaced.
 */
export function pinnedPrimaryFromEnviron(dump: string): string | undefined {
  const match = dump.match(/AI_BALANCER_PRIMARY_PROVIDER=(\S+)/)
  return match?.[1]
}

/**
 * Everything observable about the process actually serving the port.
 */
export async function inspectRunningProxy(
  options?: { readonly port?: number | undefined } | undefined,
): Promise<RunningProxy | undefined> {
  const { port = BALANCER_PORT } = {
    __proto__: null,
    ...options,
  } as { port?: number | undefined }
  const pid = await listeningPid({ port })
  if (pid === undefined) {
    return undefined
  }
  const started = (
    await readCommand('ps', ['-o', 'lstart=', '-p', String(pid)])
  ).trim()
  const cwdOut = await readCommand('lsof', [
    '-a',
    '-p',
    String(pid),
    '-d',
    'cwd',
    '-Fn',
  ])
  const cwdLine = cwdOut
    .split(/\r?\n/)
    .find(line => line.startsWith('n'))
    ?.slice(1)
    .trim()
  const environ = await readCommand('ps', ['eww', '-p', String(pid)])
  return {
    cwd: cwdLine || undefined,
    cwdExists: cwdLine ? existsSync(cwdLine) : false,
    pid,
    pinnedPrimary: pinnedPrimaryFromEnviron(environ),
    startedAt: started || undefined,
  }
}

/**
 * The rung the CURRENT code and environment would select, with the reason.
 */
export function configuredRung(
  model: string = DEFAULT_REPORT_MODEL,
  env: NodeJS.ProcessEnv = process.env,
): {
  effective: string
  purpose: string
  verdict: ReturnType<typeof primaryRungVerdict>
  wireModel: string
} {
  const pinned = PRIMARY_PROVIDER
  const wireModel = mapToPrimaryModel(model, pinned, env) ?? pinned
  const purpose = declaredPurpose(env)
  const verdict = primaryRungVerdict(pinned, wireModel, { purpose: purpose })
  return {
    effective: verdict.admitted ? pinned : PROVIDER_ANTHROPIC,
    purpose,
    verdict,
    wireModel,
  }
}

/**
 * The failover ladder this purpose may actually walk, in order.
 */
export function admissibleLadder(
  model: string = DEFAULT_REPORT_MODEL,
  env: NodeJS.ProcessEnv = process.env,
): ReadonlyArray<{ primary: string; wireModel: string }> {
  const raw = buildFailoverLadder(
    'sonnet',
    false,
    PRIMARY_PROVIDER,
    PROVIDER_UPSTREAMS,
    model,
    env,
  )
  return filterLadderForPurpose(raw, declaredPurpose(env))
}

/**
 * Whether the running process disagrees with the configured pin, which is what
 * a stale long-lived proxy looks like from outside.
 */
/**
 * Whether the listening proxy belongs to this checkout. A health probe only
 * proves something answers on the port, so it reports a proxy started from a
 * since-deleted checkout as fine; that gap let an 8-day-old process serve a
 * week of sessions, carrying none of the policy written after it started.
 * Identity is the cwd: the proxy reads its policy from the tree it was
 * spawned in, so a different tree is a different policy.
 */
export function proxyServesRepo(
  running: RunningProxy,
  repoRoot: string,
): boolean {
  return running.cwdExists && running.cwd === repoRoot
}

export function stalenessNote(
  running: RunningProxy | undefined,
  configuredPrimary: string,
): string | undefined {
  if (running === undefined) {
    return undefined
  }
  if (!running.cwdExists) {
    return (
      `STALE: pid ${running.pid} is running from ${running.cwd ?? 'an unknown directory'}, which no longer exists. ` +
      'It cannot be carrying any policy change made since it started. ' +
      'Fix: kill it and let the SessionStart probe restart it from this checkout.'
    )
  }
  if (
    running.pinnedPrimary !== undefined &&
    running.pinnedPrimary !== configuredPrimary
  ) {
    return (
      `STALE: pid ${running.pid} is pinned to ${running.pinnedPrimary}, but this environment resolves ${configuredPrimary}. ` +
      'The running process wins, because it is the one answering. ' +
      'Fix: kill it and let the SessionStart probe restart it.'
    )
  }
  return undefined
}

/**
 * Everything the report prints, gathered once so each renderer stays pure.
 */
interface ActiveRungReport {
  readonly configured: ReturnType<typeof configuredRung>
  readonly ladder: ReadonlyArray<{ primary: string; wireModel: string }>
  readonly resolvedModel: string
  readonly running: RunningProxy | undefined
  readonly stale: string | undefined
}

/**
 * The model id the report resolves for, from `--model` or the default.
 */
function reportModelFromArgv(argv: readonly string[]): string {
  const modelFlag = argv.indexOf('--model')
  if (modelFlag < 0) {
    return DEFAULT_REPORT_MODEL
  }
  return argv[modelFlag + 1] ?? DEFAULT_REPORT_MODEL
}

function renderActiveRungJson(report: ActiveRungReport): void {
  const { effective, purpose, verdict, wireModel } = report.configured
  logger.log(
    JSON.stringify(
      {
        configured: {
          admitted: verdict.admitted,
          effective,
          pinned: PRIMARY_PROVIDER,
          purpose,
          reason: verdict.reason,
          wireModel,
        },
        ladder: report.ladder,
        model: report.resolvedModel,
        running: report.running,
        stale: report.stale,
      },
      undefined,
      2,
    ),
  )
}

/**
 * The "Configured by this environment" block.
 */
function renderConfiguredRungLines(report: ActiveRungReport): void {
  const { effective, purpose, verdict, wireModel } = report.configured
  logger.log('  Configured by this environment')
  logger.log(
    `    primary pin   ${PRIMARY_PROVIDER}${getEnvValue(PRIMARY_ENV) ? ` (${PRIMARY_ENV})` : ' (default)'}`,
  )
  logger.log(`    wire model    ${wireModel}`)
  logger.log(
    `    purpose       ${purpose}${getEnvValue(PURPOSE_ENV) ? ` (${PURPOSE_ENV})` : ' (default)'}`,
  )
  logger.log(
    `    seat          ${isFreeRung({ primary: PRIMARY_PROVIDER, wireModel }) ? 'FREE' : 'PAID'}`,
  )
  logger.log(`    effective     ${effective}`)
  logger.log(`    why           ${verdict.reason}`)
}

/**
 * The "Running proxy" block.
 */
function renderRunningProxyLines(running: RunningProxy | undefined): void {
  logger.log('  Running proxy')
  if (running === undefined) {
    logger.log(`    nothing is listening on :${BALANCER_PORT}`)
    return
  }
  logger.log(`    pid           ${running.pid}`)
  logger.log(`    started       ${running.startedAt ?? 'unknown'}`)
  logger.log(
    `    cwd           ${running.cwd ?? 'unknown'}${running.cwdExists ? '' : '  (MISSING)'}`,
  )
  logger.log(`    pinned to     ${running.pinnedPrimary ?? '(no pin)'}`)
}

function renderActiveRungText(report: ActiveRungReport): void {
  logger.log(`ai-balancer active rung (for ${report.resolvedModel})`)
  logger.log('')
  renderConfiguredRungLines(report)
  logger.log('')
  renderRunningProxyLines(report.running)
  logger.log('')
  logger.log(`  Ladder admitted for purpose ${report.configured.purpose}`)
  for (let i = 0, { length } = report.ladder; i < length; i += 1) {
    const rung = report.ladder[i]!
    logger.log(`    ${i + 1}. ${rung.primary}  ${rung.wireModel}`)
  }
  if (report.stale !== undefined) {
    logger.log('')
    logger.error(`  ${report.stale}`)
  }
}

export async function main(): Promise<number> {
  const argv = process.argv.slice(2)
  const resolvedModel = reportModelFromArgv(argv)
  const running = await inspectRunningProxy()
  const report: ActiveRungReport = {
    configured: configuredRung(resolvedModel),
    ladder: admissibleLadder(resolvedModel),
    resolvedModel,
    running,
    stale: stalenessNote(running, PRIMARY_PROVIDER),
  }
  if (argv.includes('--json')) {
    renderActiveRungJson(report)
  } else {
    renderActiveRungText(report)
  }
  return report.stale === undefined ? 0 : 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'report which ai-balancer rung is active, why it was chosen, and whether the running proxy is stale',
  help: `Usage: node .vowen/scripts/ai/balancer/active-rung.mts [--model <id>] [--json]

  --model <id>  resolve the rung for this Anthropic model id (default ${DEFAULT_REPORT_MODEL})
  --json        machine-readable output

Prints the rung this environment would select and the rung the RUNNING proxy is
pinned to. Exits 1 when they disagree, or when the running proxy's working
directory no longer exists, because a long-lived proxy started from a deleted
checkout cannot carry any policy change made since it started.`,
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
