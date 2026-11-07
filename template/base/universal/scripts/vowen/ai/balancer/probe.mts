#!/usr/bin/env node
/*
 * @file SessionStart balancer probe for ANY repo's settings.json, keel
 *   member or not: make sure the ai-balancer proxy answers on :7778
 *   (starting it from THIS checkout when down), then append
 *   `export ANTHROPIC_BASE_URL='http://localhost:7778'` to CLAUDE_ENV_FILE so
 *   the session's model traffic — subagent fan-outs included — routes through
 *   the balancer's equivalence table instead of going provider-direct. Same
 *   contract as the keel SessionStart hook (ai-balancer-proxy-start), but
 *   runnable as a plain script: hooks registered in a NON-member checkout
 *   (depscan et al.) point their command at this file. Fail-closed: a
 *   balancer that cannot start costs the offload, never the session — the
 *   env write is simply skipped.
 */

import {
  looksLikeAnthropicApiKey,
  resolveAnthropicApiKey,
} from '../anthropic-key.mts'
import { BALANCER_PROXY_RELATIVE_PATH } from '../../paths.mts'
import { getScriptLogger } from '../../process/script-output.mts'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import {
  spawn,
  spawnSync,
} from '@fleet/lib-stable/process/spawn/child'

import { resetLatencyStore } from '../../balancer/latency.mts'
import { needsRestart, requiresPortRetire } from '../../balancer/liveness.mts'
import {
  BALANCER_PORT,
  observeBalancerReadiness,
  probeHealth,
} from './liveness.mts'
export { observeLiveness, probeHealth, probeServes } from './liveness.mts'
export type { ServeProbe } from './liveness.mts'
import { inspectRunningProxy } from './active-rung.mts'
import { balancerPrimaryProvider } from '../../balancer/settings.mts'
export { balancerPrimaryProvider }

import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'

import type { ScriptMeta } from '../../process/main/run.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

const logger = getScriptLogger()

const SPAWN_WAIT_BUDGET_MS = 2000
const SPAWN_POLL_INTERVAL_MS = 100
/**
 * The proxy script, found rather than assumed.
 *
 * `new URL('./proxy.mts', import.meta.url)` is right when this file runs from
 * source and WRONG once it is inlined into the hook pack, where the sibling
 * path lands in `.claude/hooks/vowen/_dist/` and does not exist. The spawn then
 * launches a missing file, the child exits immediately, and the caller reports
 * only that the balancer never came up — the same silent no-op that made a
 * mis-resolved path in the SessionStart hook invisible for so long.
 *
 * So: take the sibling when it is really there, otherwise walk up for the
 * canonical location. Both layouts resolve, and neither guesses.
 */
function resolveProxyScript(): string {
  const beside = fileURLToPath(new URL('./proxy.mts', import.meta.url))
  if (existsSync(beside)) {
    return beside
  }
  // From the owner in paths.mts, never re-spelled: this copy still said
  // `ai-balancer/` after the proxy moved to `ai/balancer/`, so the walk found
  // nothing and a running proxy could not be matched to its own tree.
  const relative = path.join(...BALANCER_PROXY_RELATIVE_PATH.split('/'))
  let dir = path.dirname(beside)
  for (let i = 0; i < 8; i += 1) {
    const candidate = path.join(dir, relative)
    if (existsSync(candidate)) {
      return candidate
    }
    const parent = path.dirname(dir)
    if (parent === dir) {
      break
    }
    dir = parent
  }
  // Nothing found: return the sibling so the failure names a real path rather
  // than the last directory the walk happened to reach.
  return beside
}

const PROXY_SCRIPT = resolveProxyScript()

/**
 * Every live descendant of the proxy, from a single `ps` snapshot.
 *
 * Snapshot-then-signal, because a process that exits mid-walk reparents its
 * children to init and they would vanish from a later query while still
 * running. Returns nothing when `ps` is unavailable, which degrades to
 * signalling the proxy alone — the previous behavior.
 */
export function proxyDescendantPids(pid: number): number[] {
  const result = spawnSync('ps', ['-Ao', 'pid,ppid'], {
    encoding: 'utf8',
    timeout: 5000,
  })
  if (result.status !== 0 || typeof result.stdout !== 'string') {
    return []
  }
  const childrenByParent = new Map<number, number[]>()
  const lines = result.stdout.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    // pid then ppid; the header row fails to match and is skipped.
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(lines[i]!)
    if (!match) {
      continue
    }
    const parent = Number(match[2])
    const siblings = childrenByParent.get(parent)
    if (siblings) {
      siblings.push(Number(match[1]))
    } else {
      childrenByParent.set(parent, [Number(match[1])])
    }
  }
  const collected: number[] = []
  const seen = new Set<number>([pid])
  const queue = [pid]
  while (queue.length > 0) {
    const next = queue.shift()!
    for (const child of childrenByParent.get(next) ?? []) {
      if (!seen.has(child)) {
        seen.add(child)
        collected.push(child)
        queue.push(child)
      }
    }
  }
  return collected
}

/**
 * Retire the proxy holding the port, reporting whether the port came free.
 *
 * SIGTERM is the proxy's own graceful shutdown path, and the return is the
 * OBSERVED result rather than the signal's: a process that ignores the signal,
 * or one this user may not signal, must not read as retired, or the spawn that
 * follows would race a port that is still held.
 *
 * Lives here rather than in the hook that first needed it, because the stalled
 * restart path in {@link ensureBalancerHealthy} needs it too and a script may
 * not import a hook.
 */
export async function retireProxy(pid: number): Promise<boolean> {
  // Reap the DESCENDANTS first, not just the listener.
  //
  // The balancer spawns AI CLIs to serve requests, and those spawn their own
  // trees. Signalling only the proxy leaves every one of them running and
  // reparented to init, where nothing will ever collect them — the exact leak
  // `agent-orphan-sweep.mts` was written to clean up after, measured at 10 GB
  // in one session. Killing the tree at the moment of retirement is how that
  // never accumulates in the first place.
  //
  // Descendants first: the table is snapshotted before any signal, so both
  // orders reach every pid, but killing children first stops the proxy from
  // spawning more while the walk is in flight.
  for (const descendant of proxyDescendantPids(pid)) {
    try {
      process.kill(descendant, 'SIGTERM')
    } catch {
      // Already gone, or not ours to signal.
    }
  }
  try {
    process.kill(pid, 'SIGTERM')
  } catch {
    // Already gone, or not ours to signal; the probe below settles which.
  }
  const deadline = Date.now() + SPAWN_WAIT_BUDGET_MS
  while (Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop -- serial poll of one endpoint
    await sleep(SPAWN_POLL_INTERVAL_MS)
    // eslint-disable-next-line no-await-in-loop -- serial poll of one endpoint
    if (!(await probeHealth())) {
      return true
    }
  }
  return false
}

/**
 * Whether `envFile` is a DYNAMIC, per-session file we may modify in place.
 *
 * Two shapes qualify: Claude Code's own per-session hook file under
 * `~/.claude/session-env/<uuid>/`, and anything under the OS temp dir. Both are
 * machine-generated and scoped to one session, so a write touches only that
 * session. Anything else is a REAL file the operator maintains - a dotfile, a
 * committed env - and we never write there.
 */
export function isEphemeralEnvFile(envFile: string): boolean {
  const normalized = normalizePath(envFile)
  const sessionEnv = normalizePath(
    path.join(os.homedir(), '.claude', 'session-env'),
  )
  const tmp = normalizePath(os.tmpdir())
  return (
    normalized.startsWith(`${sessionEnv}/`) || normalized.startsWith(`${tmp}/`)
  )
}

/**
 * Resolve the env file we may safely write to, given the session's declared
 * one.
 *
 * When the declared file is ephemeral, it is returned unchanged - we write in
 * place. When it is a REAL file, we NEVER touch it: a copy is made under the OS
 * temp dir, `CLAUDE_ENV_FILE` is re-pointed at the copy so any process this
 * hook spawns sources the copy, and the copy path is returned. Returns
 * undefined when no env file is declared at all.
 */
export function resolveWritableEnvFile(
  options?: { envFile?: string | undefined } | undefined,
): string | undefined {
  const opts = { __proto__: null, ...options } as {
    envFile?: string | undefined
  }
  const envFile = opts.envFile ?? getEnvValue('CLAUDE_ENV_FILE')
  if (!envFile) {
    return undefined
  }
  if (isEphemeralEnvFile(envFile)) {
    return envFile
  }
  // Real file: copy, re-point, never modify the original.
  try {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ai-balancer-env-'))
    const copy = path.join(dir, path.basename(envFile))
    if (existsSync(envFile)) {
      copyFileSync(envFile, copy)
    } else {
      writeFileSync(copy, '', 'utf8')
    }
    process.env['CLAUDE_ENV_FILE'] = copy
    return copy
  } catch {
    return undefined
  }
}

/**
 * The trailing marker on every key line this module writes.
 *
 * The base-URL clearer can recognize its own line by the localhost port it
 * points at; a key line carries no such tell, and blindly dropping every
 * `ANTHROPIC_API_KEY` line would delete a key the operator exported by hand.
 * The marker is that tell, so a clear removes only what a session added.
 */
export const BALANCER_ENV_KEY_MARKER = '# ai-balancer'

/**
 * Append the resolved Anthropic key to CLAUDE_ENV_FILE, so the STARTING
 * session authenticates on the balancer route with no `apiKeyHelper` involved.
 *
 * This is the whole reason the helper is gone: Claude Code's apiKeyHelper
 * runner is spawned with neither env nor cwd, so it could never read the
 * routing flag, and returning nothing from it renders as "apiKeyHelper failed:
 * did not return a value". A SessionStart hook DOES receive the env, so the
 * same decision made here is one the flag can actually gate.
 *
 * Single quotes are safe unquoted-escaped because the value is shape-checked
 * first: an Anthropic key is `sk-ant-` plus url-safe base64, which cannot
 * contain a quote. A value failing that check is skipped rather than written.
 */
export async function writeBalancerApiKeyToEnvFile(
  options?: { envFile?: string | undefined } | undefined,
): Promise<boolean> {
  const envFile = resolveWritableEnvFile(options)
  if (!envFile) {
    return false
  }
  const resolved = await resolveAnthropicApiKey()
  if (resolved === undefined || !looksLikeAnthropicApiKey(resolved.key)) {
    return false
  }
  try {
    appendFileSync(
      envFile,
      `export ANTHROPIC_API_KEY='${resolved.key}' ${BALANCER_ENV_KEY_MARKER}\n`,
      'utf8',
    )
    return true
  } catch {
    return false
  }
}

/**
 * Strip the balancer's own key export from CLAUDE_ENV_FILE.
 *
 * Turning routing off must UNDO the auth, not merely stop adding to it: a key
 * left behind by a previous session is "another auth source" that Claude Code
 * honors over the claude.ai login, which silently disables the operator's
 * connectors. Only marked lines go, so a key the operator exported by hand
 * survives. Answers whether the file changed.
 */
export function clearBalancerApiKeyFromEnvFile(
  options?: { envFile?: string | undefined } | undefined,
): boolean {
  const envFile = resolveWritableEnvFile(options)
  if (!envFile || !existsSync(envFile)) {
    return false
  }
  try {
    const lines = readFileSync(envFile, 'utf8').split(/\r?\n/)
    const kept = lines.filter(
      line =>
        !(
          line.includes('ANTHROPIC_API_KEY') &&
          line.includes(BALANCER_ENV_KEY_MARKER)
        ),
    )
    if (kept.length === lines.length) {
      return false
    }
    writeFileSync(envFile, kept.join('\n'), 'utf8')
    return true
  } catch {
    return false
  }
}

/**
 * Append the balancer base-URL export to CLAUDE_ENV_FILE. Last-write-wins
 * over any provider-direct value the user's settings set, because the env
 * file is sourced after them.
 */
export function writeBalancerBaseUrlToEnvFile(
  options?: { envFile?: string | undefined } | undefined,
): boolean {
  const envFile = resolveWritableEnvFile(options)
  if (!envFile) {
    return false
  }
  try {
    appendFileSync(
      envFile,
      `export ANTHROPIC_BASE_URL='http://localhost:${BALANCER_PORT}'\n`,
      'utf8',
    )
    return true
  } catch {
    return false
  }
}

/**
 * Strip the balancer base-URL export from CLAUDE_ENV_FILE.
 *
 * Turning the balancer off must UNDO the routing, not merely stop adding to it.
 * A prior session's `export ANTHROPIC_BASE_URL=...` left in the env file is
 * "another auth source" that Claude Code honors over the claude.ai login, which
 * silently disables the operator's connectors. Removing only the balancer's own
 * line - matched by its localhost:port value - leaves any provider-direct base
 * URL the operator set by hand untouched. Answers whether the file changed.
 */
export function clearBalancerBaseUrlFromEnvFile(
  options?: { envFile?: string | undefined } | undefined,
): boolean {
  const envFile = resolveWritableEnvFile(options)
  if (!envFile || !existsSync(envFile)) {
    return false
  }
  const marker = `localhost:${BALANCER_PORT}`
  try {
    const lines = readFileSync(envFile, 'utf8').split(/\r?\n/)
    const kept = lines.filter(
      line => !(line.includes('ANTHROPIC_BASE_URL') && line.includes(marker)),
    )
    if (kept.length === lines.length) {
      return false
    }
    writeFileSync(envFile, kept.join('\n'), 'utf8')
    return true
  } catch {
    return false
  }
}

/**
 * Read `AI_BALANCER_PRIMARY_PROVIDER` from `~/.claude/settings.json`.
 *
 * The value lives in settings, never in this process's environment, so a
 * spawn that forwards only `process.env` starts a proxy that has never heard
 * of the operator's choice and falls back to whatever the rung policy picks.
 * That failure is invisible and expensive: the proxy substitutes the rung's
 * model id, and a rung that does not serve it answers `404 Model not found`,
 * which reaches the operator as a problem with the model they selected.
 *
 * Exported so the SessionStart hook and this script cannot disagree about
 * which provider a restarted proxy runs as.
 */

/**
 * The environment a spawned proxy needs: this process's, plus the operator's
 * configured provider when settings name one.
 */
export function proxySpawnEnv(
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const primary = balancerPrimaryProvider()
  return primary === undefined
    ? { ...base }
    : { ...base, AI_BALANCER_PRIMARY_PROVIDER: primary }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms)
  })
}

/**
 * Spawn the proxy detached so it outlives the caller, carrying the operator's
 * configured provider.
 */
export function spawnProxyDetached(): void {
  const child = spawn(
    process.execPath,
    [PROXY_SCRIPT, '--port', String(BALANCER_PORT)],
    {
      detached: true,
      env: proxySpawnEnv(),
      stdio: 'ignore',
    },
  )
  child.catch(() => undefined)
  child.process.unref()
}

/**
 * Check health and serving before recovery. Pending refreshes finish draining.
 * Recovery preserves supervisor ownership and the configured primary provider.
 * This function does not modify the session environment file.
 */
export async function ensureBalancerHealthy(
  options?: { readonly revive?: (() => boolean) | undefined } | undefined,
): Promise<boolean> {
  const { revive = () => false } = {
    __proto__: null,
    ...options,
  } as { revive?: (() => boolean) | undefined }
  const state = await observeBalancerReadiness()
  if (state === 'refreshing') {
    return true
  }
  if (!needsRestart(state)) {
    return true
  }
  // A `stalled` or `degraded` proxy is still bound to the port, so a plain
  // spawn loses to EADDRINUSE and the sick process survives the "restart".
  // Retire it, and its whole tree, first.
  if (requiresPortRetire(state)) {
    const running = await inspectRunningProxy()
    if (running !== undefined && !(await retireProxy(running.pid))) {
      // It still holds the port. Spawning now would only add a process that
      // cannot bind, so report failure and leave the port alone.
      return false
    }
  }
  // The samples described the process just retired. Keeping them would judge
  // the replacement's cold start against its predecessor's warm numbers, and
  // a cold start over the multiple would restart the fresh proxy immediately.
  resetLatencyStore()
  // Hand the restart to the supervisor when one owns the proxy. A hook-side
  // spawn is not a fallback then but a COMPETITOR: both race to bind the port,
  // the loser dies on EADDRINUSE, and the supervisor ends up watching a
  // process it did not start. Observed in the proxy log as two consecutive
  // "already listening on :7778" lines.
  if (!revive()) {
    spawnProxyDetached()
  }
  const deadline = Date.now() + SPAWN_WAIT_BUDGET_MS
  while (Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop -- serial poll of one endpoint
    await sleep(SPAWN_POLL_INTERVAL_MS)
    // eslint-disable-next-line no-await-in-loop -- serial poll of one endpoint
    if (await probeHealth()) {
      return true
    }
  }
  return false
}

export async function main(): Promise<void> {
  // Serve-aware, not a bare port probe. A proxy that answers /health while every
  // real request hangs reads as healthy to `probeHealth` alone, so the starter
  // used to certify a stalled proxy and route the session at it. This retires a
  // stalled proxy and its tree, then spawns a fresh one, before it decides the
  // session can trust the port.
  if (await ensureBalancerHealthy()) {
    if (writeBalancerBaseUrlToEnvFile()) {
      logger.log(
        '[ai-balancer] proxy serving on :7778; session routed through it.',
      )
    }
    return
  }
  // Fail-closed: no env write, Claude Code routes provider-direct.
  logger.warn(
    '[ai-balancer] proxy did not answer — session stays provider-direct.',
  )
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'probe (and start if needed) the ai-balancer proxy, then point the session at it',
  help: 'Usage: node scripts/vowen/ai/balancer/probe.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
