#!/usr/bin/env node
/**
 * @file Out-of-harness supervisor for the AI balancer proxy. WHY THIS EXISTS,
 *   AND WHY A HOOK CANNOT DO IT. Supervision used to live in two hooks:
 *   `ai-balancer-proxy-start` on SessionStart and `ai-balancer-watchdog` on
 *   UserPromptSubmit. Both run INSIDE the harness, and the harness is what the
 *   balancer serves. When the proxy dies the model calls fail, the agent stops
 *   responding, and no hook fires to restart the thing whose absence stopped
 *   them. A watchdog that only runs while the AI works cannot restore the AI.
 *   Measured twice: the proxy died, stayed dead through a whole reading pause,
 *   and only came back on the next prompt. The supervisor therefore owns a
 *   lifecycle the harness does not — launchd, systemd, or Task Scheduler —
 *   which restarts the proxy on ANY exit whatever the agent is doing, starts it
 *   at login, and writes the crash logs the detached spawn never produced.
 *   Usage: node .vowen/scripts/ai/balancer/service/index.mts
 *   <install|uninstall|status>
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { getScriptLogger } from '../../../process/script-output.mts'

import { spawnSync } from '../../../process/child-process.mts'

import {
  BALANCER_PORT,
  inspectRunningProxy,
  readCommand,
} from '../active-rung.mts'
import { installTypeSafeLoopbackCapability } from '../loopback-auth.mts'
import { COPILOT_MODEL_ENV, COPILOT_PAID_ENV } from '../copilot/rungs.mts'
import { probeServes } from '../probe.mts'
import {
  proxyProcessState,
  retireProxyGracefully,
  verifyProxyIdentity,
} from './drain.mts'
import {
  balancerPrimaryProvider,
  PRIMARY_PROVIDER_ENV,
} from '../../../balancer/settings.mts'
import {
  errLogPath,
  isSupportedPlatform,
  renderServiceUnit,
  renderWatchdogUnit,
  SERVICE_LABEL,
  SERVICE_NAME,
  WATCHDOG_LABEL,
  WATCHDOG_NAME,
} from './units.mts'
import { isMainModule } from '../../../process/is-main-module.mts'
import { runMain } from '../../../process/main/run.mts'
import { getVowenDir, getEnvValue } from '../../../paths/runtime.mts'

import { BALANCER_PROXY_RELATIVE_PATH, REPO_ROOT } from '../../../paths.mts'

import type { ScriptMeta } from '../../../process/main/run.mts'
import type { ServicePlatform } from './units.mts'

const scriptLogger = getScriptLogger()
const logger = {
  fail: scriptLogger.error,
  info: scriptLogger.log,
  success: scriptLogger.log,
  warn: scriptLogger.error,
}

export function serviceLogDir(): string {
  // ONE runtime store, resolved by vowen-lib rather than rebuilt here. The
  // logs sat loose at `~/.vowen/ai-balancer` while every other runtime
  // surface — the state DB, the cloned-tool tree — lives inside a namespaced
  // store, so a per-tool directory accumulated at the root of the user's
  // Vowen home.
  return path.join(getVowenDir(), 'logs', 'ai', 'balancer')
}

/**
 * Where each host expects a user-level unit to live.
 */
export function serviceUnitPath(
  platform: ServicePlatform,
  options?:
    | {
        readonly home?: string | undefined
        readonly label?: string | undefined
        readonly name?: string | undefined
      }
    | undefined,
): string {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const home = opts.home ?? os.homedir()
  const label = opts.label ?? SERVICE_LABEL
  const name = opts.name ?? SERVICE_NAME
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'LaunchAgents', `${label}.plist`)
  }
  if (platform === 'linux') {
    return path.join(home, '.config', 'systemd', 'user', `${name}.service`)
  }
  return path.join(home, '.vowen', 'ai-balancer', `${name}.xml`)
}

/**
 * The absolute path to the watchdog entry script, beside the proxy.
 */
export function watchdogScriptPath(
  options?: { readonly repoRoot?: string | undefined } | undefined,
): string {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const repoRoot = opts.repoRoot ?? REPO_ROOT
  return path.join(
    repoRoot,
    'scripts',
    'vowen',
    'ai',
    'balancer',
    'watchdog.mts',
  )
}

export function proxyScriptPath(
  options?: { readonly repoRoot?: string | undefined } | undefined,
): string {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const repoRoot = opts.repoRoot ?? REPO_ROOT
  return path.join(repoRoot, ...BALANCER_PROXY_RELATIVE_PATH.split('/'))
}

/**
 * Run a supervisor command, answering its exit code.
 *
 * Every failure answers non-zero, including the ones that are not an exit code
 * at all: a missing binary, a spawn that throws, or a stand-in that answers
 * nothing. Callers read non-zero as "no supervisor here", so an unreadable
 * result must never be mistaken for success — and must never throw, because
 * this sits under a hook's startup path where an exception costs the session.
 */
function run(cmd: string, args: string[]): number {
  try {
    const result = spawnSync(cmd, args, { encoding: 'utf8' })
    return result?.status ?? 1
  } catch {
    return 1
  }
}

/**
 * Attempts allowed when re-registering a unit that was just torn down.
 */
const ACTIVATE_ATTEMPTS = 5

const ACTIVATE_RETRY_MS = 1000

/**
 * Budget for the proxy to bind its port after the unit registers.
 *
 * Generous on purpose: it covers a cold Node start plus the login shell the
 * unit sources, and the cost of waiting is a slower install rather than a
 * false verdict.
 */
const HEALTH_WAIT_MS = 20_000

const HEALTH_POLL_MS = 500

/**
 * Block the calling thread. The installer is synchronous top to bottom, and an
 * async rewrite for one retry loop would spread through every caller.
 */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/**
 * Run `attempt` until it reports success, pausing between tries.
 *
 * Measured: `launchctl bootout` returns before launchd has finished tearing the
 * label down, so a `bootstrap` issued immediately after fails with error 5 and
 * leaves the proxy STOPPED — worse than not reinstalling, because the operator
 * asked for supervision and got none. The same shape bites systemd, whose
 * `daemon-reload` is likewise not synchronous with the unit disappearing.
 */
function retry(attempt: () => number): number {
  let code = 1
  for (let i = 0; i < ACTIVATE_ATTEMPTS; i += 1) {
    code = attempt()
    if (code === 0) {
      return 0
    }
    sleepSync(ACTIVATE_RETRY_MS)
  }
  return code
}

function launchdTarget(label: string = SERVICE_LABEL): string {
  return `gui/${process.getuid?.() ?? ''}/${label}`
}

/**
 * Register and start the unit, replacing any prior registration.
 *
 * Each host tears down first: launchd's `bootstrap` fails on an already-loaded
 * label, systemd needs a reload to see a rewritten unit, and `schtasks /Create`
 * refuses an existing task name without `/F`. An install that cannot replace
 * itself is one the operator has to unpick by hand.
 */
function activate(
  platform: ServicePlatform,
  unitPath: string,
  label: string = SERVICE_LABEL,
  name: string = SERVICE_NAME,
): number {
  if (platform === 'darwin') {
    const domain = `gui/${process.getuid?.() ?? ''}`
    run('launchctl', ['bootout', launchdTarget(label)])
    const code = retry(() => run('launchctl', ['bootstrap', domain, unitPath]))
    if (code !== 0) {
      return code
    }
    return run('launchctl', ['kickstart', '-k', launchdTarget(label)])
  }
  if (platform === 'linux') {
    run('systemctl', ['--user', 'daemon-reload'])
    return retry(() => run('systemctl', ['--user', 'enable', '--now', name]))
  }
  return run('schtasks', ['/Create', '/TN', name, '/XML', unitPath, '/F'])
}

function deactivate(
  platform: ServicePlatform,
  label: string = SERVICE_LABEL,
  name: string = SERVICE_NAME,
): number {
  if (platform === 'darwin') {
    return run('launchctl', ['bootout', launchdTarget(label)])
  }
  if (platform === 'linux') {
    return run('systemctl', ['--user', 'disable', '--now', name])
  }
  const stopStatus = run('schtasks', ['/End', '/TN', name])
  if (stopStatus !== 0) {
    return stopStatus
  }
  return run('schtasks', ['/Delete', '/TN', name, '/F'])
}

function queryStatus(
  platform: ServicePlatform,
  label: string = SERVICE_LABEL,
  name: string = SERVICE_NAME,
): number {
  if (platform === 'darwin') {
    return run('launchctl', ['print', launchdTarget(label)])
  }
  if (platform === 'linux') {
    return run('systemctl', ['--user', 'is-enabled', name])
  }
  return run('schtasks', ['/Query', '/TN', name])
}

/**
 * Non-secret configuration the unit carries.
 *
 * Only routing config, and it is LOAD-BEARING. Measured: a supervised proxy
 * started without the primary provider fell back to its default upstream and
 * forwarded an Anthropic key to it. The upstream rejected the key and the
 * operator saw "The API key you provided is invalid" — an authentication
 * error whose real cause was a routing default. The value is read through the
 * same resolver the hook uses, so a supervised proxy and a hook-spawned one
 * cannot route differently.
 *
 * Credentials are deliberately absent: the proxy resolves provider keys from
 * the keychain per request, and `assertNoSecretEnv` refuses to render a unit
 * carrying anything credential-shaped.
 */
export function supervisorEnv(
  options?:
    | {
        readonly primary?: string | undefined
      }
    | undefined,
): Record<string, string> {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const primary =
    opts.primary ??
    getEnvValue(PRIMARY_PROVIDER_ENV) ??
    balancerPrimaryProvider()
  const out: Record<string, string> = {}
  const update = getEnvValue('AI_BALANCER_UPDATE')
  if (update === 'auto' || update === 'disable' || update === 'notify') {
    out['AI_BALANCER_UPDATE'] = update
  }
  if (primary) {
    out[PRIMARY_PROVIDER_ENV] = primary
  }
  if (getEnvValue(COPILOT_PAID_ENV) === '1') {
    out[COPILOT_PAID_ENV] = '1'
  }
  const model = getEnvValue(COPILOT_MODEL_ENV)
  if (model) {
    out[COPILOT_MODEL_ENV] = model
  }
  return out
}

/**
 * Poll until the proxy answers its health endpoint, or the budget runs out.
 *
 * A supervisor start is asynchronous: the unit registers immediately and the
 * proxy binds a moment later, so an immediate check reports a false failure.
 *
 * AN OPEN PORT IS NOT HEALTH. Measured: a proxy that accepted connections and
 * answered `/health` in under a millisecond while every real request timed out
 * with no response at all. A port check would have certified it, so this asks
 * for the endpoint rather than the socket. That still does not prove the proxy
 * can reach an upstream — `probeServes` answers that — but it is the strongest
 * signal available without spending a token.
 */
export function waitForHealth(
  port: number,
  options?: { readonly budgetMs?: number | undefined } | undefined,
): boolean {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const budgetMs = opts.budgetMs ?? HEALTH_WAIT_MS
  const deadline = Date.now() + budgetMs
  while (Date.now() < deadline) {
    if (
      run('curl', [
        '-fsS',
        '-m',
        '2',
        '-o',
        '/dev/null',
        `http://127.0.0.1:${port}/health`,
      ]) === 0
    ) {
      return true
    }
    sleepSync(HEALTH_POLL_MS)
  }
  return false
}

async function replaceWindowsIncumbent(config: {
  readonly replace: boolean | undefined
  readonly script: string
}): Promise<number> {
  const safeConfig = { __proto__: null, ...config }
  if (!safeConfig.replace) {
    logger.fail(
      'AI balancer install stopped: this platform cannot gracefully signal a running proxy. Expected an idle, stopped proxy on Windows. Fix: let its sessions finish before installation.',
    )
    return 1
  }
  if (deactivate('win32') !== 0) {
    logger.fail(
      'AI balancer refresh stopped: the Windows task could not stop and unregister. Expected a removed incumbent before replacement. Fix: stop the task, then retry refresh.',
    )
    return 1
  }
  return await installPreparedService('win32', safeConfig.script)
}

export async function installService(
  options?:
    | {
        readonly platform?: string | undefined
        readonly replace?: boolean | undefined
      }
    | undefined,
): Promise<number> {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const platform = opts.platform ?? process.platform
  if (!isSupportedPlatform(platform)) {
    logger.fail(`ai-balancer service: no supervisor for platform ${platform}.`)
    return 1
  }
  const script = proxyScriptPath()
  if (!existsSync(script)) {
    logger.fail(`ai-balancer service: no proxy at ${script}.`)
    return 1
  }
  if (serviceIsInstalled({ platform }) && !opts.replace) {
    logger.fail(
      'AI balancer install stopped: a proxy supervisor is already registered. Expected an unregistered service for installation. Fix: use pnpm run ai-balancer:service refresh.',
    )
    return 1
  }
  const incumbent = await inspectRunningProxy({ port: BALANCER_PORT })
  if (!incumbent) {
    return await installPreparedService(platform, script)
  }
  if (platform === 'win32') {
    return await replaceWindowsIncumbent({
      replace: opts.replace,
      script,
    })
  }
  if (
    !(await verifyProxyIdentity(incumbent.pid, { script, port: BALANCER_PORT }))
  ) {
    logger.fail(
      'AI balancer install stopped: listener identity does not match this proxy. Expected matching health PID and node script command. Fix: inspect the listener on port 7778 before retrying.',
    )
    return 1
  }
  const paused = watchdogIsInstalled({ platform })
  if (paused && signalWatchdog(platform, 'SIGSTOP') !== 0) {
    logger.fail(
      'AI balancer install stopped: watchdog pause failed. Expected a paused watchdog before draining. Fix: inspect ai-balancer:service status and retry.',
    )
    return 1
  }
  let drainStarted = false
  let retired = false
  try {
    if (paused && !(await watchdogIsPaused(platform))) {
      logger.fail(
        'AI balancer install stopped: watchdog did not enter a stopped state. Expected confirmed suspension before draining. Fix: inspect its supervisor and retry.',
      )
      return 1
    }
    drainStarted = true
    retired = await retireProxyGracefully(incumbent.pid)
    if (!retired) {
      logger.fail(
        'AI balancer install stopped: proxy drain did not finish within its budget. Expected natural exit without interrupting streams. Fix: let requests finish and retry installation.',
      )
      return 1
    }
    return await installPreparedService(platform, script)
  } finally {
    finishWatchdogHandoff(platform, { paused, drainStarted, retired })
  }
}

function finishWatchdogHandoff(
  platform: ServicePlatform,
  state: { paused: boolean; drainStarted: boolean; retired: boolean },
): void {
  if (!state.paused) {
    return
  }
  if (!state.drainStarted || state.retired) {
    if (signalWatchdog(platform, 'SIGCONT') !== 0) {
      logger.warn(
        'AI balancer watchdog resume failed after service handoff. Expected a running watchdog. Fix: retry pnpm run ai-balancer:service install after inspecting service status.',
      )
    }
    return
  }
  logger.warn(
    'AI balancer watchdog remains paused during incomplete proxy drain. Existing streams remain running; no forced termination occurred. Fix: let requests finish, then retry pnpm run ai-balancer:service refresh to restore supervision.',
  )
}

async function watchdogIsPaused(platform: ServicePlatform): Promise<boolean> {
  const status =
    platform === 'darwin'
      ? await readCommand('launchctl', ['print', launchdTarget(WATCHDOG_LABEL)])
      : await readCommand('systemctl', [
          '--user',
          'show',
          WATCHDOG_NAME,
          '--property=MainPID',
          '--value',
        ])
  const pid =
    platform === 'darwin'
      ? status.match(/^\s*pid = (\d+)\s*$/m)?.[1]
      : status.trim()
  if (!pid || !/^\d+$/.test(pid) || Number(pid) <= 0) {
    return false
  }
  for (let attempt = 0; attempt < 10; attempt += 1) {
    if (proxyProcessState(Number(pid))?.includes('T')) {
      return true
    }
    sleepSync(10)
  }
  return false
}

function signalWatchdog(
  platform: ServicePlatform,
  signal: 'SIGSTOP' | 'SIGCONT',
): number {
  if (platform === 'darwin') {
    return run('launchctl', ['kill', signal, launchdTarget(WATCHDOG_LABEL)])
  }
  return platform === 'linux'
    ? run('systemctl', [
        '--user',
        'kill',
        '--kill-whom=main',
        `--signal=${signal}`,
        WATCHDOG_NAME,
      ])
    : run('schtasks', [
        signal === 'SIGSTOP' ? '/End' : '/Run',
        '/TN',
        WATCHDOG_NAME,
      ])
}

async function installPreparedService(
  platform: ServicePlatform,
  script: string,
): Promise<number> {
  const environment = supervisorEnv()
  const logDir = serviceLogDir()
  mkdirSync(logDir, { recursive: true })
  const unitPath = serviceUnitPath(platform)
  mkdirSync(path.dirname(unitPath), { recursive: true })
  writeFileSync(
    unitPath,
    renderServiceUnit(platform, {
      env: environment,
      logDir,
      nodePath: process.execPath,
      port: BALANCER_PORT,
      script,
      shell: getEnvValue('SHELL'),
      workingDirectory: REPO_ROOT,
    }),
    'utf8',
  )
  const code = activate(platform, unitPath)
  if (code !== 0) {
    logger.fail(
      `ai-balancer service: activation failed (${code}). Unit written to ${unitPath}.`,
    )
    return 1
  }
  // Do not claim success on registration alone. A unit can register, start,
  // and still be unable to serve — which is exactly what happened when the job
  // lacked the login environment: it bound the port, answered /health, and
  // could not do its job. Registration is not health.
  if (!waitForHealth(BALANCER_PORT)) {
    logger.fail(
      `ai-balancer service: registered, but the proxy never answered /health on ${BALANCER_PORT}. Check ${errLogPath(logDir)}.`,
    )
    return 1
  }
  // Health is not enough: a proxy can answer /health and still fail every
  // request, so the install succeeds only once the REQUEST path responds. Reuses
  // the balancer's OWN serve probe rather than a second implementation: two
  // probes would be free to disagree about what "serving" means.
  const probe = await probeServes()
  if (!probe.served) {
    logger.fail(
      `ai-balancer service: the proxy answers /health but served no request. Check ${errLogPath(logDir)}.`,
    )
    return 1
  }
  const serving = await inspectRunningProxy({ port: BALANCER_PORT })
  const owned =
    serving !== undefined &&
    (platform === 'win32'
      ? serviceIsInstalled({ platform }) &&
        (await verifyProxyIdentity(serving.pid, {
          port: BALANCER_PORT,
          script,
        }))
      : await serviceOwnsProcess(serving.pid, { platform }))
  if (!serving || !owned) {
    logger.fail(
      'AI balancer install failed: the serving listener is not owned by the registered supervisor. Expected matching listener and supervisor PIDs. Fix: inspect ai-balancer:service status and retry after resolving the competing listener.',
    )
    return 1
  }
  if (watchdogIsInstalled({ platform })) {
    if (signalWatchdog(platform, 'SIGCONT') !== 0) {
      logger.fail(
        'AI balancer install failed: the existing watchdog could not resume. Expected its registration to remain running. Fix: inspect its supervisor status before retrying.',
      )
      return 1
    }
    logger.success(
      `ai-balancer service: supervising the proxy on port ${BALANCER_PORT}.`,
    )
    return 0
  }
  // The proxy supervisor restarts a DEAD proxy, but a hung-but-alive proxy
  // never exits, so nothing reacts. The watchdog is the timer that probes and
  // revives it, supervised the same way. It is best-effort: a proxy under a
  // live supervisor is the load-bearing guarantee, and the watchdog only closes
  // the hang gap on top of it, so its failure warns rather than fails install.
  const watchdogUnitPath = serviceUnitPath(platform, {
    label: WATCHDOG_LABEL,
    name: WATCHDOG_NAME,
  })
  mkdirSync(path.dirname(watchdogUnitPath), { recursive: true })
  writeFileSync(
    watchdogUnitPath,
    renderWatchdogUnit(
      platform,
      {
        env: environment,
        logDir,
        nodePath: process.execPath,
        port: BALANCER_PORT,
        script,
        shell: getEnvValue('SHELL'),
        workingDirectory: REPO_ROOT,
      },
      watchdogScriptPath(),
    ),
    'utf8',
  )
  if (
    activate(platform, watchdogUnitPath, WATCHDOG_LABEL, WATCHDOG_NAME) !== 0
  ) {
    logger.warn(
      'ai-balancer service: the proxy is supervised, but the watchdog unit did not register; a hung proxy will not self-heal until the next session.',
    )
  }
  logger.success(
    `ai-balancer service: supervising the proxy on port ${BALANCER_PORT}.`,
  )
  logger.info(`  Logs: ${logDir}`)
  return 0
}

export function uninstallService(
  options?: { readonly platform?: string | undefined } | undefined,
): number {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const platform = opts.platform ?? process.platform
  if (!isSupportedPlatform(platform)) {
    logger.fail(`ai-balancer service: no supervisor for platform ${platform}.`)
    return 1
  }
  deactivate(platform)
  deactivate(platform, WATCHDOG_LABEL, WATCHDOG_NAME)
  logger.success('ai-balancer service: removed.')
  return 0
}

export function serviceStatus(
  options?: { readonly platform?: string | undefined } | undefined,
): number {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const platform = opts.platform ?? process.platform
  if (!isSupportedPlatform(platform)) {
    logger.fail(`ai-balancer service: no supervisor for platform ${platform}.`)
    return 1
  }
  if (queryStatus(platform) !== 0) {
    logger.warn('ai-balancer service: not installed.')
    return 1
  }
  logger.success('ai-balancer service: installed.')
  return 0
}

/**
 * Whether a supervisor owns the proxy on this host.
 *
 * The hooks read this to decide whether to spawn: when a supervisor is
 * registered, a hook-side spawn only races it for the port.
 */
export function serviceIsInstalled(
  options?: { readonly platform?: string | undefined } | undefined,
): boolean {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const platform = opts.platform ?? process.platform
  return isSupportedPlatform(platform) && queryStatus(platform) === 0
}

export async function serviceOwnsProcess(
  pid: number,
  options?: { platform?: string | undefined } | undefined,
): Promise<boolean> {
  const opts = { __proto__: null, ...options } as typeof options
  const platform = opts?.platform ?? process.platform
  if (platform === 'darwin') {
    const status = await readCommand('launchctl', ['print', launchdTarget()])
    const owner = status.match(/^\s*pid = (\d+)\s*$/m)?.[1]
    return owner !== undefined && Number(owner) === pid
  }
  if (platform === 'linux') {
    const status = await readCommand('systemctl', [
      '--user',
      'show',
      SERVICE_NAME,
      '--property=MainPID',
      '--value',
    ])
    return /^\d+\s*$/.test(status) && Number(status.trim()) === pid
  }
  return false
}

/**
 * Whether the periodic watchdog unit is registered. The proxy supervisor
 * restarts a dead proxy; this second unit is the timer that heals a hung one,
 * so a supervised proxy without it still has the hang gap open.
 */
export function watchdogIsInstalled(
  options?: { readonly platform?: string | undefined } | undefined,
): boolean {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const platform = opts.platform ?? process.platform
  return (
    isSupportedPlatform(platform) &&
    queryStatus(platform, WATCHDOG_LABEL, WATCHDOG_NAME) === 0
  )
}

/**
 * Cached registration verdict.
 *
 * `serviceIsInstalled` shells out, and the watchdog asks once per prompt.
 * Registration does not change inside one hook process, so the answer is
 * resolved at most once per process.
 */
let installedCache: boolean | undefined

export function serviceIsInstalledCached(): boolean {
  if (installedCache === undefined) {
    installedCache = serviceIsInstalled()
  }
  return installedCache
}

/**
 * Forget the cached verdict, so a test can re-resolve it.
 */
export function resetServiceCache(): void {
  installedCache = undefined
}

/**
 * Hand the restart to whatever owns the proxy's lifecycle.
 *
 * Answers false when no supervisor is registered, which is the caller's signal
 * to fall back to its own detached spawn. When one IS registered, a hook-side
 * spawn is not a fallback but a COMPETITOR: both processes race to bind 7778,
 * the loser dies on EADDRINUSE, and which one survives is a coin flip. Worse,
 * the supervisor would then be watching a process it did not start.
 */
export function reviveViaService(): boolean {
  if (!serviceIsInstalledCached()) {
    return false
  }
  return kickstartService()
}

/**
 * Ask the supervisor to restart the proxy, rather than spawning a competitor.
 */
export function kickstartService(
  options?: { readonly platform?: string | undefined } | undefined,
): boolean {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const platform = opts.platform ?? process.platform
  if (!isSupportedPlatform(platform)) {
    return false
  }
  if (platform === 'darwin') {
    return run('launchctl', ['kickstart', '-k', launchdTarget()]) === 0
  }
  if (platform === 'linux') {
    return run('systemctl', ['--user', 'restart', SERVICE_NAME]) === 0
  }
  run('schtasks', ['/End', '/TN', SERVICE_NAME])
  return run('schtasks', ['/Run', '/TN', SERVICE_NAME]) === 0
}

export async function main(): Promise<number> {
  const action = process.argv[2] ?? 'status'
  if (action === 'refresh') {
    await installTypeSafeLoopbackCapability()
    return await installService({ replace: true })
  }
  if (action === 'install') {
    await installTypeSafeLoopbackCapability()
    return await installService()
  }
  if (action === 'uninstall') {
    return uninstallService()
  }
  if (action === 'status') {
    return serviceStatus()
  }
  logger.fail(`ai-balancer service: unknown action '${action}'.`)
  return 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'supervises the AI balancer proxy from outside the harness, so a death the agent cannot survive is restarted anyway',
  help: `Usage: node .vowen/scripts/ai/balancer/service/index.mts <action>

  install    write the service unit and start supervising
  uninstall  stop supervising and remove the unit
  refresh    wait for idle requests, then restart through the active supervisor
  status     report whether the unit is registered (default)`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
