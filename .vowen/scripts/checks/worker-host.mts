/**
 * @file Persistent worker_threads host for executing read-only Vowen check
 *   modules without paying per-check Node.js process startup overhead.
 *   Each worker boots once, holds the shared `.git/index` repo snapshot in
 *   memory, captures stdout/stderr per invocation, and delegates to
 *   `runMainAsync` so return values and fail-soft errors match standalone CLI
 *   execution identically.
 */

import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { parentPort, workerData } from 'node:worker_threads'

import { runMainAsync } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { REPO_SNAPSHOT_KEY } from './repo-snapshot.mts'
import { installWorkerVfs } from './worker-vfs.mts'
import type { WorkerVfsController } from './worker-vfs.mts'

const WORKER_RUN_MAIN_CAPTURE_KEY = Symbol.for(
  'vowen.check.workerRunMainCapture',
)

interface WorkerInitData {
  readonly root: string
  readonly trackedFiles: readonly string[]
  readonly triggerMatches?:
    | Readonly<Record<string, readonly string[]>>
    | undefined
}

interface WorkerUpdateSnapshotRequest {
  readonly type: 'update-snapshot'
  readonly id: number
  readonly trackedFiles: readonly string[]
  readonly triggerMatches?:
    | Readonly<Record<string, readonly string[]>>
    | undefined
  readonly changedRelPaths?: readonly string[] | undefined
}

interface WorkerRunRequest {
  readonly type?: 'run' | undefined
  readonly id: number
  readonly scriptAbsPath: string
  readonly extraArgs: readonly string[]
  readonly mode: 'runMain' | 'exportMain'
}

type WorkerInboundMessage = WorkerRunRequest | WorkerUpdateSnapshotRequest

interface WorkerRunResponse {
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

const init = workerData as WorkerInitData | undefined
const port = parentPort

let activeTouched: Set<string> | undefined
let activeTouchedDirs: Set<string> | undefined
let activeScopes: Set<string> | undefined
let activeUsedUnscoped = false
let activeTouchedExternal = false
let vfsController: WorkerVfsController | undefined
let snapshotState:
  | {
      root: string
      trackedFiles: readonly string[]
      triggerMatches: Readonly<Record<string, readonly string[]>> | undefined
      gitCache: Map<string, unknown>
      recordGlobRead: (
        patterns: readonly string[],
        matched: readonly string[],
      ) => void
      recordScopedGit: (scope: string | undefined) => void
      recordUnscopedGit: () => void
    }
  | undefined

// Matches JS/TS source glob extensions including brace expansions like `*.{ts,mts}`.
const CODE_GLOB_EXT_RE =
  /\.(?:[cm]?[jt]sx?|\{[^}]*(?:ts|js|mts|mjs|cts|cjs)[^}]*\})$/

function classifyGlobScope(patterns: readonly string[]): string | undefined {
  if (patterns.length === 0) {
    return undefined
  }
  if (
    patterns.every(
      p =>
        p.startsWith('packages/ai/catalog/hooks/') ||
        p.startsWith('.claude/hooks/'),
    )
  ) {
    return 'hooks'
  }
  if (
    patterns.every(
      p =>
        p.startsWith('packages/ai/catalog/skills/') ||
        p.startsWith('.claude/skills/'),
    )
  ) {
    return 'skills'
  }
  if (patterns.every(p => p.endsWith('.md') || p.endsWith('.mdx'))) {
    return 'docs'
  }
  if (patterns.every(p => p.endsWith('.json') || p.endsWith('.jsonc'))) {
    return 'json'
  }
  if (patterns.every(p => p.endsWith('.yml') || p.endsWith('.yaml'))) {
    return 'yaml'
  }
  if (patterns.every(p => CODE_GLOB_EXT_RE.test(p))) {
    return 'code'
  }
  return undefined
}

if (init) {
  vfsController = installWorkerVfs(init.root)
  snapshotState = {
    root: init.root,
    trackedFiles: init.trackedFiles,
    triggerMatches: init.triggerMatches,
    gitCache: new Map<string, unknown>(),
    recordGlobRead(patterns: readonly string[], matched: readonly string[]) {
      if (!activeTouched || !activeScopes) {
        return
      }
      const scope = classifyGlobScope(patterns)
      if (scope) {
        activeScopes.add(scope)
      }
      if (matched.length > 512) {
        if (!scope) {
          activeUsedUnscoped = true
        }
        return
      }
      for (let i = 0, { length } = matched; i < length; i += 1) {
        activeTouched.add(matched[i]!)
      }
    },
    recordScopedGit(scope: string | undefined) {
      if (!activeScopes) {
        return
      }
      if (scope) {
        activeScopes.add(scope)
      } else {
        activeUsedUnscoped = true
      }
    },
    recordUnscopedGit() {
      activeUsedUnscoped = true
    },
  }
  ;(globalThis as Record<PropertyKey, unknown>)[REPO_SNAPSHOT_KEY] =
    snapshotState
}

interface LoadedEntrypoint {
  readonly fn: () => unknown
  readonly meta?: ScriptMeta | undefined
}

const loadedEntrypoints = new Map<string, LoadedEntrypoint>()

async function resolveEntrypoint(
  req: WorkerRunRequest,
): Promise<LoadedEntrypoint | undefined> {
  const existing = loadedEntrypoints.get(req.scriptAbsPath)
  if (existing) {
    return existing
  }
  const globals = globalThis as Record<PropertyKey, unknown>
  let captured: LoadedEntrypoint | undefined
  if (req.mode === 'runMain') {
    globals[WORKER_RUN_MAIN_CAPTURE_KEY] = (
      fn: () => unknown,
      meta?: ScriptMeta | undefined,
    ) => {
      captured = { fn, meta }
    }
    process.argv = [process.execPath, req.scriptAbsPath, ...req.extraArgs]
  } else {
    process.argv = [
      process.execPath,
      '__vowen_check_worker__',
      ...req.extraArgs,
    ]
  }
  try {
    const mod = (await import(pathToFileURL(req.scriptAbsPath).href)) as {
      main?: (() => unknown) | undefined
    }
    if (captured) {
      loadedEntrypoints.set(req.scriptAbsPath, captured)
      return captured
    }
    if (typeof mod.main === 'function') {
      const entry: LoadedEntrypoint = { fn: () => mod.main!() }
      loadedEntrypoints.set(req.scriptAbsPath, entry)
      return entry
    }
    return undefined
  } finally {
    delete globals[WORKER_RUN_MAIN_CAPTURE_KEY]
  }
}

function captureStreamWrites(chunks: string[]): () => void {
  const origStdoutWrite = process.stdout.write.bind(process.stdout)
  const origStderrWrite = process.stderr.write.bind(process.stderr)
  const intercept = (
    chunk: string | Uint8Array,
    encodingOrCb?: BufferEncoding | ((err?: Error | null) => void),
    cb?: (err?: Error | null) => void,
  ): boolean => {
    const encoding = typeof encodingOrCb === 'string' ? encodingOrCb : 'utf8'
    chunks.push(
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(encoding),
    )
    const done = typeof encodingOrCb === 'function' ? encodingOrCb : cb
    if (done) {
      done(null)
    }
    return true
  }
  process.stdout.write = intercept as typeof process.stdout.write
  process.stderr.write = intercept as typeof process.stderr.write
  return () => {
    process.stdout.write = origStdoutWrite
    process.stderr.write = origStderrWrite
  }
}

function mergeVfsObservation(): void {
  const vfsObs = vfsController?.endObservation()
  if (!vfsObs) {
    return
  }
  if (vfsObs.touchedExternal) {
    activeTouchedExternal = true
  }
  if (vfsObs.usedDirWalk) {
    activeUsedUnscoped = true
    return
  }
  if (activeTouched) {
    for (let i = 0, { length } = vfsObs.touchedFiles; i < length; i += 1) {
      activeTouched.add(vfsObs.touchedFiles[i]!)
    }
  }
  if (activeTouchedDirs) {
    for (let i = 0, { length } = vfsObs.touchedDirs; i < length; i += 1) {
      activeTouchedDirs.add(vfsObs.touchedDirs[i]!)
    }
  }
}

function finalizeObservedDeps(): {
  readonly touchedFiles?: readonly string[] | undefined
  readonly touchedDirs?: readonly string[] | undefined
  readonly scopes?: readonly string[] | undefined
  readonly touchedExternal?: boolean | undefined
} {
  mergeVfsObservation()
  const ext = activeTouchedExternal ? { touchedExternal: true } : {}
  if (activeUsedUnscoped) {
    return ext
  }
  const hasScopes = Boolean(activeScopes && activeScopes.size > 0)
  const hasFiles = Boolean(
    activeTouched && activeTouched.size > 0 && activeTouched.size <= 512,
  )
  const hasDirs = Boolean(
    activeTouchedDirs &&
    activeTouchedDirs.size > 0 &&
    activeTouchedDirs.size <= 256,
  )
  return {
    ...ext,
    ...(hasScopes ? { scopes: [...activeScopes!] } : {}),
    ...(hasFiles ? { touchedFiles: [...activeTouched!] } : {}),
    ...(hasDirs ? { touchedDirs: [...activeTouchedDirs!] } : {}),
  }
}

async function runCheckInWorker(
  req: WorkerRunRequest,
): Promise<WorkerRunResponse> {
  const start = performance.now()
  const chunks: string[] = []
  const origArgv = process.argv
  const restoreStreams = captureStreamWrites(chunks)
  activeTouched = new Set<string>()
  activeTouchedDirs = new Set<string>()
  activeScopes = new Set<string>()
  activeUsedUnscoped = false
  activeTouchedExternal = false
  try {
    const entry = await resolveEntrypoint(req)
    if (!entry) {
      return {
        id: req.id,
        ok: false,
        ms: Math.round(performance.now() - start),
        output: '',
        fallback: true,
      }
    }
    process.argv = [process.execPath, req.scriptAbsPath, ...req.extraArgs]
    process.exitCode = 0
    vfsController?.beginObservation()
    await runMainAsync(
      () => entry.fn() as number | undefined | void,
      entry.meta,
    )
    const observed = finalizeObservedDeps()
    const exitCode = Number(process.exitCode ?? 0)
    return {
      id: req.id,
      ok: exitCode === 0,
      ms: Math.round(performance.now() - start),
      output: chunks.join(''),
      ...observed,
    }
  } catch (error) {
    vfsController?.endObservation()
    const message = error instanceof Error ? error.message : String(error)
    const existing = chunks.join('')
    return {
      id: req.id,
      ok: false,
      ms: Math.round(performance.now() - start),
      output: existing ? `${existing}${message}\n` : `${message}\n`,
    }
  } finally {
    restoreStreams()
    process.argv = origArgv
    process.exitCode = 0
    activeTouched = undefined
    activeTouchedDirs = undefined
    activeScopes = undefined
    activeUsedUnscoped = false
    activeTouchedExternal = false
  }
}

if (port) {
  port.on('message', (msg: WorkerInboundMessage) => {
    if (msg.type === 'update-snapshot') {
      if (snapshotState) {
        snapshotState.trackedFiles = msg.trackedFiles
        snapshotState.triggerMatches = msg.triggerMatches
        snapshotState.gitCache.clear()
      }
      vfsController?.invalidate(msg.changedRelPaths)
      port.postMessage({ id: msg.id, ok: true, ms: 0, output: '' })
      return
    }
    void runCheckInWorker(msg).then(res => {
      port.postMessage(res)
    })
  })
}
