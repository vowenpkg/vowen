/*
 * @file Ensure a gh scope for one flow and return only scopes it acquired.
 *
 *   The canonical `pnpm gh login` requests `workflow` in the standing keel
 *   login. The publish pipeline checks that scope before dispatching. This
 *   lease also supports older or nonstandard tokens by granting a missing
 *   scope and dropping only the scope it acquired.
 *
 *   - The release is UNCONDITIONAL. `try/finally` covers a thrown body, and a
 *     signal handler plus an `exit` hook cover the ways a `finally` never
 *     runs: Ctrl-C, a SIGTERM from a parent, a `process.exit` somewhere below.
 *   - The release is SYNCHRONOUS (`spawnSync`), because a signal handler
 *     cannot await. One code path serves the normal exit and the interrupt,
 *     so the path that runs when things go wrong is the path that is exercised
 *     every single run.
 *   - A scope the operator ALREADY HELD is never dropped. The lease records
 *     what it granted, and gives back only that. Reducing a standing token
 *     the operator deliberately widened would be its own quiet breakage.
 *   - A grant is verified by READ-BACK. gh reports what was requested; only
 *     `gh auth status` reports what landed. See `formatScopeGrantMismatch`.
 *
 *   Nothing here reads or prints a token. It moves scope NAMES.
 */

import { joinAnd } from '@fleet/lib-stable/arrays/join'
import process from 'node:process'

import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import {
  spawn,
  spawnSync,
} from '@fleet/lib-stable/process/spawn/child'

import {
  formatScopeGrantMismatch,
  readGhAuthState,
  refreshScopeArgs,
} from './gh-auth.mts'
import { spawnGhDeviceFlowWith } from './gh-device-flow.mts'
import {
  formatHostsRestored,
  ghHostsPath,
  readGhHosts,
  restoreGhHostsWhenWiped,
} from './gh-hosts-file.mts'

const logger = getDefaultLogger()

/**
 * The scopes the `npm publish` pipeline borrows: it dispatches the
 * `publish-npm.yml` workflow by name, which is what `workflow` buys.
 */
export const PUBLISH_GH_SCOPES: readonly string[] = ['workflow']

/**
 * The gh side of a lease, injected so a test never spawns gh or opens a
 * browser. `revoke` is synchronous by contract — the interrupt path calls it
 * from a signal handler, where there is nothing to await into.
 */
export interface GhScopeIo {
  /**
   * Grant `scopes` in ONE approval. Async: a grant is an interactive device
   * flow, and there is a browser round trip inside it.
   */
  grant: (scopes: readonly string[]) => Promise<void>
  /**
   * The scopes the active token carries right now, read back from gh.
   */
  readScopes: () => readonly string[]
  /**
   * Drop `scopes`. MUST be synchronous.
   */
  revoke: (scopes: readonly string[]) => void
}

/**
 * A borrowed set of scopes. `acquired` is what this lease granted and is
 * therefore all it may give back; `preHeld` is what the operator already had
 * and this lease must leave exactly as it found it.
 */
export interface GhScopeLease {
  readonly acquired: readonly string[]
  readonly preHeld: readonly string[]
  released: boolean
}

/**
 * The scopes in `required` that `held` does not already cover. Pure — the
 * whole acquire decision, checkable without gh.
 */
export function scopesToAcquire(
  held: readonly string[],
  required: readonly string[],
): string[] {
  return required.filter(scope => !held.includes(scope))
}

/**
 * What a lease may give back: what it granted, and nothing else. Pure.
 *
 * The pre-held set is deliberately absent from the answer. An operator who ran
 * `scope:add workflow` by hand this morning still has it after this flow
 * finishes — a release that "tidied up" their token would be a surprise
 * reduction nobody asked for, and the operator would find out the next time
 * something failed for a reason that had nothing to do with it.
 */
export function scopesToRelease(lease: GhScopeLease): readonly string[] {
  return lease.released ? [] : lease.acquired
}

/**
 * The default gh side: real spawns, the device flow for the grant, and the
 * hosts-file wipe guard wrapped around both directions.
 *
 * The wipe guard is here rather than at the call sites because BOTH a grant
 * and a drop are `gh auth refresh`, and it is the refresh that can leave
 * `hosts.yml` holding `{}`. See `gh-hosts-file.mts`.
 */
export function defaultGhScopeIo(): GhScopeIo {
  return {
    grant: async (scopes: readonly string[]) => {
      await withHostsGuard(async () => {
        await spawnGhDeviceFlowWith(spawn, {
          args: refreshScopeArgs({ add: scopes.join(',') }),
        })
      })
    },
    readScopes: () => readGhAuthState().scopes,
    revoke: (scopes: readonly string[]) => {
      const filePath = ghHostsPath()
      const before = readGhHosts({ filePath })
      // Synchronous on purpose: this is the path a SIGINT takes, and an async
      // drop is a drop that loses the race with process teardown.
      spawnSync('gh', refreshScopeArgs({ remove: scopes.join(',') }), {
        stdio: 'inherit',
      })
      if (restoreGhHostsWhenWiped({ before, filePath })) {
        logger.warn(formatHostsRestored(filePath))
      }
    },
  }
}

/**
 * Run `body` with gh's host registry snapshotted, restoring it when the body
 * leaves it wiped. See `gh-hosts-file.mts` for why the wipe matters.
 */
export async function withHostsGuard<T>(body: () => Promise<T>): Promise<T> {
  const filePath = ghHostsPath()
  const before = readGhHosts({ filePath })
  try {
    return await body()
  } finally {
    if (restoreGhHostsWhenWiped({ before, filePath })) {
      logger.warn(formatHostsRestored(filePath))
    }
  }
}

/**
 * Borrow every scope in `scopes` that the token does not already carry.
 *
 * Throws the read-back mismatch block when a grant reports success without
 * landing — a lease built on a scope that is not there would run the whole
 * flow and fail at the dispatch, after the build.
 */
export async function acquireGhScopes(
  config: { flow: string; scopes: readonly string[] },
  options?: GhScopeIoOptions | undefined,
): Promise<GhScopeLease> {
  const cfg = { __proto__: null, ...config } as typeof config
  const io = ioOf(options)
  const held = io.readScopes()
  const preHeld = cfg.scopes.filter(scope => held.includes(scope))
  const wanted = scopesToAcquire(held, cfg.scopes)
  if (!wanted.length) {
    logger.log(
      `${cfg.flow}: gh already carries ${joinAnd(cfg.scopes)} — borrowing nothing, dropping nothing.`,
    )
    return { acquired: [], preHeld, released: true }
  }
  logger.log(
    `${cfg.flow}: borrowing the ${joinAnd(wanted)} gh scope for this run — ` +
      'gh prints a one-time code and the approval happens in your browser. ' +
      'It is dropped again when the run ends, however it ends.',
  )
  await io.grant(wanted)
  // The READ-BACK decides. gh's own success line names what was asked for,
  // and a lease that trusted it would hand a flow a scope the token never got.
  const granted = io.readScopes()
  const short = scopesToAcquire(granted, wanted)
  if (short.length) {
    throw new Error(
      `${cfg.flow}: ${formatScopeGrantMismatch({ granted, requested: wanted })}`,
    )
  }
  return { acquired: wanted, preHeld, released: false }
}

/**
 * The injectable gh surface a lease borrows through. Omitted means the real
 * one.
 */
export interface GhScopeIoOptions {
  io?: GhScopeIo | undefined
}

/**
 * What `armGhScopeRelease` needs on top of the io surface: the emitter the
 * signal handlers attach to, so a test arms a stub instead of `process`.
 */
export interface GhScopeArmOptions extends GhScopeIoOptions {
  target?: NodeJS.EventEmitter | undefined
}

/**
 * The io surface an options bag names, or the real one.
 */
export function ioOf(options?: GhScopeIoOptions | undefined): GhScopeIo {
  const opts = { __proto__: null, ...options } as GhScopeIoOptions
  return opts.io ?? defaultGhScopeIo()
}

/**
 * Give back exactly what the lease borrowed. Synchronous, and idempotent: the
 * `finally`, the signal handler, and the `exit` hook can all reach it, and
 * only the first one does anything.
 */
export function releaseGhScopes(
  lease: GhScopeLease,
  options?: GhScopeIoOptions | undefined,
): void {
  const io = ioOf(options)
  const giving = scopesToRelease(lease)
  lease.released = true
  if (!giving.length) {
    return
  }
  logger.log(`gh:auth: dropping the borrowed ${joinAnd(giving)} scope.`)
  io.revoke(giving)
}

/**
 * The signals a release must survive.
 *
 * SIGINT is the operator's Ctrl-C, SIGTERM a parent's stop, SIGHUP a closed
 * terminal. All three end this process without running a `finally`, which is
 * exactly when a borrowed scope would be left behind on the standing token.
 */
export const RELEASE_SIGNALS: readonly NodeJS.Signals[] = [
  'SIGHUP',
  'SIGINT',
  'SIGTERM',
]

/**
 * Arm the paths a `finally` does not cover, and answer the disarm function.
 *
 * The signal handler re-raises after releasing rather than exiting with a
 * made-up code: adding a listener suppresses Node's default action, so a
 * handler that just returned would swallow the operator's Ctrl-C. Removing the
 * listener and re-sending the same signal gives the caller's shell the exit
 * status it expects.
 */
export function armGhScopeRelease(
  lease: GhScopeLease,
  options?: GhScopeArmOptions | undefined,
): () => void {
  const opts = { __proto__: null, ...options } as GhScopeArmOptions
  const io = ioOf(options)
  const target = opts.target ?? process
  const onExit = (): void => {
    releaseGhScopes(lease, { io })
  }
  const handlers = new Map<NodeJS.Signals, () => void>()
  for (let i = 0, { length } = RELEASE_SIGNALS; i < length; i += 1) {
    const signal = RELEASE_SIGNALS[i]!
    const handler = (): void => {
      disarm()
      releaseGhScopes(lease, { io })
      // Re-raise so the shell sees a signal death, not a silent exit.
      process.kill(process.pid, signal)
    }
    handlers.set(signal, handler)
    target.on(signal, handler)
  }
  target.on('exit', onExit)
  function disarm(): void {
    for (const [signal, handler] of handlers) {
      target.removeListener(signal, handler)
    }
    target.removeListener('exit', onExit)
  }
  return disarm
}

/**
 * Run `body` holding `config.scopes`, and give back whatever was borrowed
 * however the run ends.
 *
 * The ONE entry point a flow should call. A caller that acquires and releases
 * by hand has to remember the interrupt path, and the interrupt path is the
 * one nobody tests.
 */
export async function withGhScopes<T>(
  config: { flow: string; scopes: readonly string[] },
  body: () => Promise<T>,
  options?: GhScopeIoOptions | undefined,
): Promise<T> {
  const io = ioOf(options)
  const lease = await acquireGhScopes(config, { io })
  const disarm = armGhScopeRelease(lease, { io })
  try {
    return await body()
  } finally {
    disarm()
    releaseGhScopes(lease, { io })
  }
}
