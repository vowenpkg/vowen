/**
 * @file Warm persistent worker_threads pool and execution session coordinator
 *   for `.vowen/scripts/check.mts`. Eliminates per-check Node.js startup costs
 *   for exported-`main()` check scripts while preserving automatic subprocess
 *   fallback, shared `.git/index` repo snapshots, LPT scheduling, and
 *   fail-closed incremental verdict caching.
 */

import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'

import { normalizePath } from '../paths/normalize.mts'
import { runNativeTriggerScan } from './native-scanner.mts'
import type { RepoSnapshot } from './repo-snapshot.mts'
import {
  lookupCachedVerdict,
  recordCheckVerdict,
  recordTiming,
} from './verdict-cache.mts'
import type { CheckEngineCacheState } from './verdict-cache.mts'

export interface WorkerStepResult {
  label: string
  ms: number
  ok: boolean
  output: string
  skipped?: boolean | undefined
  advisorySkipped?: boolean | undefined
}

interface PendingJob {
  readonly id: number
  readonly scriptAbsPath: string
  readonly extraArgs: readonly string[]
  readonly mode: 'runMain' | 'exportMain'
  readonly resolve: (res: WorkerReply) => void
}

interface WorkerReply {
  readonly id: number
  readonly ok: boolean
  readonly ms: number
  readonly output: string
  readonly touchedFiles?: readonly string[] | undefined
  readonly touchedDirs?: readonly string[] | undefined
  readonly scopes?: readonly string[] | undefined
  readonly touchedExternal?: boolean | undefined
  readonly fallback?: boolean | undefined
}

const WORKER_HOST_URL = new URL('./worker-host.mts', import.meta.url)

// Matches `export function main(` or `export async function main(`.
const EXPORT_MAIN_RE = /\bexport\s+(?:async\s+)?function\s+main\s*\(/
// Matches `if (isMainModule(...)) { ... runMain( ...` entrypoint guards.
const RUN_MAIN_GUARD_RE =
  /\bif\s*\(\s*isMainModule\([^)]*\)\s*\)\s*\{[^}]*\brunMain\s*\(/
// Scripts calling `process.exit(` or `process.chdir(` need subprocess isolation.
const UNSAFE_WORKER_API_RE = /\bprocess\.(?:exit|chdir)\s*\(/
// Scripts using custom `registerHooks` need subprocess isolation.
const DISALLOWED_WORKER_IMPORT_RE = /\bregisterHooks\b/

export type WorkerEligibilityMode = 'exportMain' | 'none' | 'runMain'

const eligibilityCache = new Map<string, WorkerEligibilityMode>()

export function classifyWorkerEligibility(
  scriptAbsPath: string,
): WorkerEligibilityMode {
  const cached = eligibilityCache.get(scriptAbsPath)
  if (cached !== undefined) {
    return cached
  }
  let mode: WorkerEligibilityMode = 'none'
  try {
    if (existsSync(scriptAbsPath)) {
      const text = readFileSync(scriptAbsPath, 'utf8')
      const safe =
        !UNSAFE_WORKER_API_RE.test(text) &&
        !DISALLOWED_WORKER_IMPORT_RE.test(text)
      if (safe) {
        if (RUN_MAIN_GUARD_RE.test(text)) {
          mode = 'runMain'
        } else if (EXPORT_MAIN_RE.test(text)) {
          mode = 'exportMain'
        }
      }
    }
  } catch {
    mode = 'none'
  }
  eligibilityCache.set(scriptAbsPath, mode)
  return mode
}

export function isWorkerEligibleScript(scriptAbsPath: string): boolean {
  return classifyWorkerEligibility(scriptAbsPath) !== 'none'
}

interface WorkerSlot {
  readonly worker: Worker
  busy: boolean
  current?: PendingJob | undefined
}

export class CheckWorkerPool {
  readonly #maxWorkers: number
  #snapshot: RepoSnapshot | undefined
  #triggerMatches: Readonly<Record<string, readonly string[]>> | undefined
  readonly #slots: WorkerSlot[] = []
  readonly #queue: PendingJob[] = []
  #nextId = 1
  #closed = false

  constructor(
    maxWorkers: number,
    snapshot: RepoSnapshot | undefined,
    triggerMatches?: Readonly<Record<string, readonly string[]>> | undefined,
  ) {
    this.#maxWorkers = Math.max(1, maxWorkers)
    this.#snapshot = snapshot
    this.#triggerMatches = triggerMatches
  }

  setInitialTriggerMatches(
    matches: Readonly<Record<string, readonly string[]>> | undefined,
  ): void {
    this.#triggerMatches = matches
  }

  async updateSnapshot(
    snapshot: RepoSnapshot | undefined,
    triggerMatches: Readonly<Record<string, readonly string[]>> | undefined,
    changedRelPaths?: readonly string[] | undefined,
  ): Promise<void> {
    this.#snapshot = snapshot
    this.#triggerMatches = triggerMatches
    if (this.#slots.length === 0 || !snapshot) {
      return
    }
    await Promise.all(
      this.#slots.map(
        slot =>
          new Promise<void>(resolve => {
            const id = this.#nextId++
            const job: PendingJob = {
              id,
              scriptAbsPath: '',
              extraArgs: [],
              mode: 'exportMain',
              resolve: () => resolve(),
            }
            slot.busy = true
            slot.current = job
            slot.worker.postMessage(
              {
                type: 'update-snapshot',
                id,
                trackedFiles: snapshot.trackedFiles,
                triggerMatches,
                changedRelPaths,
              },
              [],
            )
          }),
      ),
    )
  }

  run(
    scriptAbsPath: string,
    extraArgs: readonly string[],
    mode: 'runMain' | 'exportMain' = 'exportMain',
  ): Promise<WorkerReply> {
    return new Promise(resolve => {
      const job: PendingJob = {
        id: this.#nextId++,
        scriptAbsPath,
        extraArgs,
        mode,
        resolve,
      }
      const idle = this.#slots.find(slot => !slot.busy)
      if (idle) {
        this.#dispatch(idle, job)
        return
      }
      if (this.#slots.length < this.#maxWorkers && !this.#closed) {
        const slot = this.#spawnSlot()
        this.#dispatch(slot, job)
        return
      }
      this.#queue.push(job)
    })
  }

  #spawnSlot(): WorkerSlot {
    const worker = new Worker(WORKER_HOST_URL, {
      workerData: this.#snapshot
        ? {
            root: this.#snapshot.root,
            trackedFiles: this.#snapshot.trackedFiles,
            triggerMatches: this.#triggerMatches,
          }
        : undefined,
    })
    const slot: WorkerSlot = { worker, busy: false }
    worker.on('message', (reply: WorkerReply) => {
      const done = slot.current
      slot.current = undefined
      slot.busy = false
      if (done) {
        done.resolve(reply)
      }
      this.#drain(slot)
    })
    worker.on('error', () => {
      const failed = slot.current
      slot.current = undefined
      slot.busy = false
      const idx = this.#slots.indexOf(slot)
      if (idx >= 0) {
        this.#slots.splice(idx, 1)
      }
      if (failed) {
        failed.resolve({
          id: failed.id,
          ok: false,
          ms: 0,
          output: '',
          fallback: true,
        })
      }
      this.#pumpQueue()
    })
    this.#slots.push(slot)
    return slot
  }

  #dispatch(slot: WorkerSlot, job: PendingJob): void {
    slot.busy = true
    slot.current = job
    slot.worker.postMessage(
      {
        id: job.id,
        scriptAbsPath: job.scriptAbsPath,
        extraArgs: job.extraArgs,
        mode: job.mode,
      },
      [],
    )
  }

  #drain(slot: WorkerSlot): void {
    if (this.#closed) {
      return
    }
    const next = this.#queue.shift()
    if (next) {
      this.#dispatch(slot, next)
    }
  }

  #pumpQueue(): void {
    if (this.#closed || this.#queue.length === 0) {
      return
    }
    const idle = this.#slots.find(slot => !slot.busy)
    if (idle) {
      const next = this.#queue.shift()!
      this.#dispatch(idle, next)
      return
    }
    if (this.#slots.length < this.#maxWorkers) {
      const next = this.#queue.shift()!
      this.#dispatch(this.#spawnSlot(), next)
    }
  }

  async close(): Promise<void> {
    this.#closed = true
    const slots = this.#slots.splice(0)
    await Promise.all(slots.map(slot => slot.worker.terminate()))
  }
}

export interface CheckExecutionSession {
  readonly repoRoot: string
  readonly snapshot: RepoSnapshot | undefined
  readonly cache: CheckEngineCacheState
  readonly allowVerdictCache: boolean
  readonly exclusiveMode: boolean
  readonly cacheHits: number
  readonly executedCount: number
  execute: (
    cmd: string,
    cmdArgs: string[],
    label: string,
    spawnFallback: () => Promise<WorkerStepResult>,
  ) => Promise<WorkerStepResult>
  setExclusiveMode: (exclusive: boolean) => void
  close: () => Promise<void>
}

export function resolveWorkerConcurrency(
  envConcurrency: string | undefined,
  cores: number = os.availableParallelism?.() ?? 4,
): number {
  const parsed = Number.parseInt(envConcurrency ?? '', 10)
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed
  }
  return cores <= 1 ? 1 : Math.min(8, Math.max(2, cores - 1))
}

function resolveRepoRelativeScript(
  repoRoot: string,
  cmd: string,
  cmdArgs: readonly string[],
):
  | { scriptAbsPath: string; scriptRelPath: string; extraArgs: string[] }
  | undefined {
  if (cmd !== 'node' || cmdArgs.length === 0) {
    return undefined
  }
  const first = cmdArgs[0]!
  if (!first.endsWith('.mts') || first.startsWith('-')) {
    return undefined
  }
  const abs = path.isAbsolute(first) ? first : path.resolve(repoRoot, first)
  const rel = normalizePath(path.relative(repoRoot, abs))
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return undefined
  }
  return {
    scriptAbsPath: abs,
    scriptRelPath: rel,
    extraArgs: cmdArgs.slice(1),
  }
}

export function createCheckExecutionSession(config: {
  readonly repoRoot: string
  readonly snapshot: RepoSnapshot | undefined
  readonly cache: CheckEngineCacheState
  readonly allowVerdictCache: boolean
  readonly maxWorkers: number
  readonly enableWorkers?: boolean | undefined
  readonly enableNativeTriggerScan?: boolean | undefined
  readonly existingPool?: CheckWorkerPool | undefined
}): CheckExecutionSession {
  const {
    allowVerdictCache,
    cache,
    enableNativeTriggerScan = false,
    enableWorkers = true,
    existingPool,
    maxWorkers,
    repoRoot,
    snapshot,
  } = config
  const ownsPool = !existingPool
  let nativeScanRan = Boolean(existingPool)
  const pool =
    existingPool ??
    (enableWorkers ? new CheckWorkerPool(maxWorkers, snapshot) : undefined)
  let exclusiveMode = false
  let cacheHits = 0
  let executedCount = 0

  const ensureNativeTriggerScan = (): void => {
    if (nativeScanRan || !enableNativeTriggerScan || !snapshot || !pool) {
      return
    }
    nativeScanRan = true
    const matches = runNativeTriggerScan(repoRoot, snapshot.trackedFiles)
    if (matches) {
      pool.setInitialTriggerMatches(matches)
    }
  }

  const runInWorkerOrFallback = async (
    target: {
      scriptAbsPath: string
      scriptRelPath: string
      extraArgs: string[]
    },
    label: string,
    allowFailureReplay: boolean,
    spawnFallback: () => Promise<WorkerStepResult>,
  ): Promise<{
    result: WorkerStepResult
    touchedFiles?: readonly string[] | undefined
    touchedDirs?: readonly string[] | undefined
    scopes?: readonly string[] | undefined
    deterministicFailure: boolean
  }> => {
    const mode =
      pool && !exclusiveMode
        ? classifyWorkerEligibility(target.scriptAbsPath)
        : 'none'
    if (pool && mode !== 'none') {
      ensureNativeTriggerScan()
      const reply = await pool.run(target.scriptAbsPath, target.extraArgs, mode)
      if (!reply.fallback) {
        return {
          result: {
            label,
            ms: reply.ms,
            ok: reply.ok,
            output: reply.output,
          },
          touchedFiles: reply.touchedFiles,
          touchedDirs: reply.touchedDirs,
          scopes: reply.scopes,
          deterministicFailure:
            !reply.ok && allowFailureReplay && !reply.touchedExternal,
        }
      }
    }
    return {
      result: await spawnFallback(),
      deterministicFailure: false,
    }
  }

  const session: CheckExecutionSession = {
    repoRoot,
    snapshot,
    cache,
    allowVerdictCache,
    get exclusiveMode() {
      return exclusiveMode
    },
    get cacheHits() {
      return cacheHits
    },
    get executedCount() {
      return executedCount
    },
    setExclusiveMode(next: boolean) {
      exclusiveMode = next
    },
    async execute(cmd, cmdArgs, label, spawnFallback) {
      const target = resolveRepoRelativeScript(repoRoot, cmd, cmdArgs)
      if (!target) {
        executedCount += 1
        const res = await spawnFallback()
        recordTiming(cache, label, res.ms)
        return res
      }
      const canCache =
        allowVerdictCache && !exclusiveMode && snapshot !== undefined
      const allowFailureReplay =
        canCache && !process.env['CI'] && !process.env['VOWEN_CHECK_RELEASE']
      if (canCache) {
        const hit = lookupCachedVerdict(
          cache,
          snapshot,
          target.scriptRelPath,
          target.extraArgs,
          allowFailureReplay,
        )
        if (hit) {
          cacheHits += 1
          return {
            label,
            ms: 0,
            ok: hit.ok,
            output: hit.output,
          }
        }
      }
      executedCount += 1
      const outcome = await runInWorkerOrFallback(
        target,
        label,
        allowFailureReplay,
        spawnFallback,
      )
      recordTiming(cache, label, outcome.result.ms)
      if (canCache) {
        recordCheckVerdict({
          state: cache,
          snapshot,
          scriptRelPath: target.scriptRelPath,
          extraArgs: target.extraArgs,
          ok: outcome.result.ok,
          output: outcome.result.output,
          touchedFiles: outcome.touchedFiles,
          touchedDirs: outcome.touchedDirs,
          scopes: outcome.scopes,
          deterministicFailure: outcome.deterministicFailure,
        })
      }
      return outcome.result
    },
    async close() {
      if (pool && ownsPool) {
        await pool.close()
      }
    },
  }
  return session
}

const ACTIVE_SESSION_KEY = Symbol.for('vowen.check.activeSession')

export function getActiveCheckSession(): CheckExecutionSession | undefined {
  return (globalThis as Record<PropertyKey, unknown>)[ACTIVE_SESSION_KEY] as
    | CheckExecutionSession
    | undefined
}

export function setActiveCheckSession(
  session: CheckExecutionSession | undefined,
): void {
  const g = globalThis as Record<PropertyKey, unknown>
  if (session === undefined) {
    delete g[ACTIVE_SESSION_KEY]
  } else {
    g[ACTIVE_SESSION_KEY] = session
  }
}

export const WORKER_HOST_PATH = fileURLToPath(WORKER_HOST_URL)
