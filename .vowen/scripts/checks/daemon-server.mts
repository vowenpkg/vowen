#!/usr/bin/env node
/**
 * @file Persistent warm local check daemon (`vowen-checkd`). Listens on
 *   `.cache/vowen/checkd.sock` with a 10-minute idle timeout, keeping the warm
 *   `worker_threads` pool (all 301 check modules + virtual FS/AST caches),
 *   in-memory verdict cache, and live FSEvents-tracked `.git/index` snapshot
 *   hot across runs, plus debounced speculative background pre-checking on
 *   save.
 */

import { existsSync, mkdirSync, rmSync, statSync, watch } from 'node:fs'
import type { FSWatcher } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { runHookGateCli } from '../../../packages/check/codify/hook-gate.mts'
import { runScopedChecksCli } from '../../../packages/check/codify/scoped-runner.mts'
import { gitSync } from '../git/exec.mts'
import { COMPILE_CACHE_DIR, REPO_ROOT } from '../paths.mts'
import { normalizePath } from '../paths/normalize.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { buildCategorySteps, parseCheckCategory } from './categories.mts'
import { checkDaemonSocketPath } from './daemon-client.mts'
import { runNativeTriggerScan } from './native-scanner.mts'
import { discoverRepoChecks } from './repo.mts'
import { captureRepoSnapshot, patchRepoSnapshot } from './repo-snapshot.mts'
import type { RepoSnapshot } from './repo-snapshot.mts'
import { buildSteps, run } from './steps.mts'
import type { CheckStep } from './steps.mts'
import {
  isCheckAffectedByFiles,
  loadCheckEngineCache,
  saveCheckEngineCache,
  sortStepsLpt,
} from './verdict-cache.mts'
import {
  CheckWorkerPool,
  createCheckExecutionSession,
  resolveWorkerConcurrency,
  setActiveCheckSession,
} from './worker-runner.mts'

const IDLE_TIMEOUT_MS = 10 * 60 * 1000
const SPECULATIVE_DEBOUNCE_MS = 150
const MAX_PATCH_BATCH = 64

// Matches `.mts` script literal inside an anonymous step wrapper for LPT sort.
const STEP_SCRIPT_LABEL_RE = /['"]([^'"]+\.mts)['"]/

const RELEASE_TIER_REPO_CHECKS: ReadonlySet<string> = new Set([
  'dogfood-is-current.mts',
  'github-settings-are-conformant.mts',
  'hook-snapshot-is-active.mts',
])

const ADVISORY_REPO_CHECKS: ReadonlySet<string> = new Set([
  'dogfood-is-current.mts',
  'dogfood-lint-has-no-new-violations.mts',
  'scripts-have-unit-tests.mts',
  'template-is-format-clean.mts',
])

const EXCLUSIVE_REPO_CHECKS: ReadonlySet<string> = new Set([
  'dogfood-is-current.mts',
])

interface DaemonRequest {
  readonly verb?: 'hook' | 'scoped' | undefined
  readonly argv?: readonly string[] | undefined
  readonly noCache?: boolean | undefined
  readonly ping?: boolean | undefined
  readonly shutdown?: boolean | undefined
}

function captureStdio(
  fn: () => number,
): { exitCode: number; stdout: string; stderr: string } {
  let stdout = ''
  let stderr = ''
  const origOut = process.stdout.write.bind(process.stdout)
  const origErr = process.stderr.write.bind(process.stderr)
  process.stdout.write = ((chunk: unknown) => {
    stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8')
    return true
  }) as typeof process.stdout.write
  process.stderr.write = ((chunk: unknown) => {
    stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8')
    return true
  }) as typeof process.stderr.write
  try {
    const exitCode = fn()
    return { exitCode, stdout, stderr }
  } finally {
    process.stdout.write = origOut
    process.stderr.write = origErr
  }
}

function inferStepScriptRel(step: CheckStep): string | undefined {
  const match = STEP_SCRIPT_LABEL_RE.exec(String(step))
  return match ? match[1] : undefined
}

function inferStepLabel(step: CheckStep): string | undefined {
  if (step.label) {
    return step.label
  }
  const script = inferStepScriptRel(step)
  return script ? script.slice(script.lastIndexOf('/') + 1) : undefined
}

function gitPorcelain(root: string): string | undefined {
  const r = gitSync(['status', '--porcelain'], { cwd: root })
  return r.status === 0 ? String(r.stdout ?? '') : undefined
}

function isIgnoredWatchRel(rel: string): boolean {
  return (
    rel.startsWith('.cache/') ||
    rel === '.cache' ||
    rel.startsWith('node_modules/') ||
    rel === 'node_modules' ||
    (rel.startsWith('.git/') &&
      rel !== '.git/index' &&
      rel !== '.git/HEAD' &&
      !rel.startsWith('.git/refs/'))
  )
}

function diffSnapshots(
  prev: RepoSnapshot | undefined,
  next: RepoSnapshot,
): string[] | undefined {
  if (!prev) {
    return undefined
  }
  if (prev.treeFingerprint === next.treeFingerprint) {
    return []
  }
  if (prev.trackedFiles.length !== next.trackedFiles.length) {
    return undefined
  }
  const changed = new Set<string>()
  for (const key of Object.keys(prev.dirtyOids)) {
    if (prev.dirtyOids[key] !== next.dirtyOids[key]) {
      changed.add(key)
    }
  }
  for (const key of Object.keys(next.dirtyOids)) {
    if (prev.dirtyOids[key] !== next.dirtyOids[key]) {
      changed.add(key)
    }
  }
  return [...changed]
}

async function runPoolLocal<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0
  const lanes = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (next < items.length) {
        const idx = next
        next += 1
        // eslint-disable-next-line no-await-in-loop -- pool lane drains serially
        await worker(items[idx]!)
      }
    },
  )
  await Promise.all(lanes)
}

function collectRepoSteps(
  root: string,
  steps: CheckStep[],
  exclusiveSteps: CheckStep[],
): number {
  let skipped = 0
  for (const rel of discoverRepoChecks(root)) {
    const basename = path.basename(rel)
    if (RELEASE_TIER_REPO_CHECKS.has(basename)) {
      skipped += 1
      continue
    }
    const base = () => run('node', [rel])
    const classified = ADVISORY_REPO_CHECKS.has(basename)
      ? Object.assign(base, { advisory: true, label: basename })
      : Object.assign(base, { label: basename })
    if (EXCLUSIVE_REPO_CHECKS.has(basename)) {
      exclusiveSteps.push(classified)
    } else {
      steps.push(classified)
    }
  }
  return skipped
}

function formatDaemonSummary(config: {
  readonly stdoutChunks: string[]
  readonly stderrChunks: string[]
  readonly failedLabels: readonly string[]
  readonly advisoryFailures: readonly string[]
  readonly advisorySkipped: readonly string[]
  readonly skippedRelease: number
}): { exitCode: number; stdout: string; stderr: string } {
  const {
    advisoryFailures,
    advisorySkipped,
    failedLabels,
    skippedRelease,
    stderrChunks,
    stdoutChunks,
  } = config
  let exitCode = 0
  if (failedLabels.length) {
    stderrChunks.push(
      `\n[check] ${failedLabels.length} check(s) failed: ${failedLabels.join(', ')}\n`,
    )
    exitCode = 1
  }
  if (advisoryFailures.length) {
    stdoutChunks.push(
      `[check] ${advisoryFailures.length} advisory check(s) need attention: ${advisoryFailures.join(', ')}\n`,
    )
  }
  if (advisorySkipped.length) {
    stdoutChunks.push(
      `[check] ${advisorySkipped.length} downstream advisory check(s) skipped in CI: ${advisorySkipped.join(', ')}\n`,
    )
  }
  if (skippedRelease > 0) {
    stdoutChunks.push(
      `[check] ${skippedRelease} release/CI-only check(s) skipped on the interactive tier — ` +
        'run `pnpm run check --all --release` (or CI) for the full set.\n',
    )
  }
  return {
    exitCode,
    stdout: stdoutChunks.join(''),
    stderr: stderrChunks.join(''),
  }
}

function dirtyFilesStatSig(
  root: string,
  dirtyOids: Readonly<Record<string, string>>,
): string {
  const parts: string[] = []
  for (const rel of Object.keys(dirtyOids)) {
    try {
      const st = statSync(path.join(root, rel))
      parts.push(`${rel}\0${st.mtimeMs}:${st.size}`)
    } catch {
      parts.push(`${rel}\0missing`)
    }
  }
  return parts.join('\n')
}

function indexMtimeMs(root: string): number {
  try {
    return statSync(path.join(root, '.git/index')).mtimeMs
  } catch {
    return -1
  }
}

function filterAffectedSteps(
  steps: readonly CheckStep[],
  dirtyRelPaths: readonly string[],
  cache: ReturnType<typeof loadCheckEngineCache>,
): CheckStep[] {
  return steps.filter(step => {
    const scriptRel = inferStepScriptRel(step)
    if (!scriptRel) {
      return true
    }
    return isCheckAffectedByFiles(cache, scriptRel, [], dirtyRelPaths)
  })
}

export function startCheckDaemon(repoRoot: string = REPO_ROOT): net.Server {
  if (!process.env['NODE_COMPILE_CACHE']) {
    process.env['NODE_COMPILE_CACHE'] = COMPILE_CACHE_DIR
  }
  const workerWidth = resolveWorkerConcurrency(
    process.env['VOWEN_CHECK_CONCURRENCY'],
    os.availableParallelism?.() ?? 4,
  )
  const cache = loadCheckEngineCache(repoRoot)
  let lastSnapshot: RepoSnapshot | undefined
  let lastPorcelain: string | undefined
  let lastIndexMtime = -1
  let lastDirtySig = ''
  let lastTriggerMatches:
    | Readonly<Record<string, readonly string[]>>
    | undefined
  let poolHasTriggerMatches = false
  let pool: CheckWorkerPool | undefined
  let queue: Promise<void> = Promise.resolve()

  let watcher: FSWatcher | undefined
  let watcherHealthy = false
  let needsFullRefresh = true
  const pendingDirtyPaths = new Set<string>()
  let speculativeTimer: ReturnType<typeof setTimeout> | undefined
  let foregroundActive = 0

  const sockPath = checkDaemonSocketPath(repoRoot)
  mkdirSync(path.dirname(sockPath), { recursive: true })
  if (existsSync(sockPath)) {
    rmSync(sockPath, { force: true })
  }

  let idleTimer: ReturnType<typeof setTimeout> | undefined
  const server = net.createServer()

  const shutdown = async (): Promise<void> => {
    if (idleTimer) {
      clearTimeout(idleTimer)
    }
    if (speculativeTimer) {
      clearTimeout(speculativeTimer)
    }
    watcher?.close()
    watcher = undefined
    server.close()
    if (pool) {
      await pool.close()
      pool = undefined
    }
    saveCheckEngineCache(repoRoot, cache)
    rmSync(sockPath, { force: true })
  }

  const bumpIdleTimer = (): void => {
    if (idleTimer) {
      clearTimeout(idleTimer)
    }
    idleTimer = setTimeout(() => {
      void shutdown()
    }, IDLE_TIMEOUT_MS)
  }

  const fullRefreshSnapshot = (): RepoSnapshot | undefined => {
    const before = gitPorcelain(repoRoot)
    if (before === undefined) {
      return undefined
    }
    const curIdxMtime = indexMtimeMs(repoRoot)
    if (
      lastSnapshot &&
      before === lastPorcelain &&
      curIdxMtime === lastIndexMtime &&
      dirtyFilesStatSig(repoRoot, lastSnapshot.dirtyOids) === lastDirtySig
    ) {
      needsFullRefresh = false
      pendingDirtyPaths.clear()
      return lastSnapshot
    }
    const snapshot = captureRepoSnapshot(repoRoot, before)
    lastPorcelain = before
    lastIndexMtime = curIdxMtime
    lastDirtySig = snapshot
      ? dirtyFilesStatSig(repoRoot, snapshot.dirtyOids)
      : ''
    needsFullRefresh = false
    pendingDirtyPaths.clear()
    return snapshot
  }

  const refreshSnapshot = (): RepoSnapshot | undefined => {
    const curIdxMtime = indexMtimeMs(repoRoot)
    if (
      watcherHealthy &&
      lastSnapshot &&
      !needsFullRefresh &&
      curIdxMtime === lastIndexMtime
    ) {
      if (pendingDirtyPaths.size === 0) {
        return lastSnapshot
      }
      const batch = [...pendingDirtyPaths]
      pendingDirtyPaths.clear()
      const patched = patchRepoSnapshot(lastSnapshot, batch)
      if (patched) {
        lastDirtySig = dirtyFilesStatSig(repoRoot, patched.dirtyOids)
        return patched
      }
    }
    return fullRefreshSnapshot()
  }

  const syncSnapshotAndPool = async (
    wantNativeScan: boolean,
  ): Promise<{
    snapshot: RepoSnapshot | undefined
    changedPaths: readonly string[] | undefined
  }> => {
    const snapshot = refreshSnapshot()
    if (!snapshot) {
      return { changedPaths: undefined, snapshot: undefined }
    }
    const treeChanged =
      !lastSnapshot || lastSnapshot.treeFingerprint !== snapshot.treeFingerprint
    const changedPaths = treeChanged
      ? diffSnapshots(lastSnapshot, snapshot)
      : []
    if (wantNativeScan && (treeChanged || !lastTriggerMatches)) {
      lastTriggerMatches = runNativeTriggerScan(repoRoot, snapshot.trackedFiles)
      poolHasTriggerMatches = false
    }
    if (!pool) {
      pool = new CheckWorkerPool(workerWidth, snapshot, lastTriggerMatches)
      poolHasTriggerMatches = Boolean(lastTriggerMatches)
    } else if (treeChanged) {
      await pool.updateSnapshot(snapshot, lastTriggerMatches, changedPaths)
      poolHasTriggerMatches = Boolean(lastTriggerMatches)
    } else if (lastTriggerMatches && !poolHasTriggerMatches) {
      await pool.updateSnapshot(snapshot, lastTriggerMatches, [])
      poolHasTriggerMatches = true
    }
    lastSnapshot = snapshot
    return { changedPaths, snapshot }
  }

  const runSpeculativePrecheck = async (): Promise<void> => {
    if (foregroundActive > 0 || !pool || !lastSnapshot) {
      return
    }
    const { changedPaths, snapshot } = await syncSnapshotAndPool(false)
    if (!snapshot || !changedPaths || changedPaths.length === 0) {
      return
    }
    const allSteps = buildSteps([]).filter(s => !s.exclusive)
    const affected = filterAffectedSteps(allSteps, changedPaths, cache)
    if (affected.length === 0 || affected.length > 48) {
      return
    }
    const session = createCheckExecutionSession({
      repoRoot,
      snapshot,
      cache,
      allowVerdictCache: true,
      maxWorkers: Math.min(workerWidth, 4),
      enableWorkers: true,
      enableNativeTriggerScan: false,
      existingPool: pool,
    })
    setActiveCheckSession(session)
    try {
      await runPoolLocal(affected, Math.min(workerWidth, 4), async step => {
        if (foregroundActive > 0) {
          return
        }
        await step()
      })
    } finally {
      setActiveCheckSession(undefined)
      if (cache.dirty) {
        setImmediate(() => {
          saveCheckEngineCache(repoRoot, cache)
        })
      }
    }
  }

  const scheduleSpeculativePrecheck = (): void => {
    if (speculativeTimer) {
      clearTimeout(speculativeTimer)
    }
    speculativeTimer = setTimeout(() => {
      speculativeTimer = undefined
      if (foregroundActive === 0 && pool && lastSnapshot) {
        queue = queue.then(() => runSpeculativePrecheck()).catch(() => {})
      }
    }, SPECULATIVE_DEBOUNCE_MS)
  }

  const attachFsWatcher = (): void => {
    try {
      watcher = watch(repoRoot, { recursive: true }, (_event, filename) => {
        if (!filename) {
          needsFullRefresh = true
          return
        }
        const rel = normalizePath(String(filename))
        if (isIgnoredWatchRel(rel)) {
          return
        }
        if (
          rel === '.git/index' ||
          rel === '.git/HEAD' ||
          rel.startsWith('.git/refs/')
        ) {
          needsFullRefresh = true
          return
        }
        pendingDirtyPaths.add(rel)
        if (pendingDirtyPaths.size > MAX_PATCH_BATCH) {
          needsFullRefresh = true
        }
        scheduleSpeculativePrecheck()
      })
      watcher.on('error', () => {
        watcherHealthy = false
        needsFullRefresh = true
      })
      watcherHealthy = true
    } catch {
      watcherHealthy = false
    }
  }

  const handleRequest = async (
    req: DaemonRequest,
  ): Promise<{ exitCode: number; stdout: string; stderr: string }> => {
    if (req.ping) {
      return { exitCode: 0, stdout: 'pong\n', stderr: '' }
    }
    if (req.shutdown) {
      setImmediate(() => {
        void shutdown()
      })
      return { exitCode: 0, stdout: 'shutting down\n', stderr: '' }
    }
    if (req.verb === 'hook') {
      return captureStdio(() => runHookGateCli(req.argv ?? [], repoRoot))
    }
    if (req.verb === 'scoped') {
      return captureStdio(() => runScopedChecksCli(req.argv ?? [], repoRoot))
    }
    const rawArgv = [...(req.argv ?? [])]
    const affectedOnly = rawArgv.includes('--affected')
    const argv = rawArgv.filter(
      a => a !== '--daemon' && a !== '--no-daemon' && a !== '--affected',
    )
    const category = parseCheckCategory(argv)
    const selected = category ? buildCategorySteps(category) : buildSteps(argv)
    let steps = selected.filter(s => !s.exclusive)
    let exclusiveSteps = selected.filter(s => s.exclusive)
    let skippedRelease = category
      ? 0
      : collectRepoSteps(repoRoot, steps, exclusiveSteps)

    const { snapshot } = await syncSnapshotAndPool(
      !affectedOnly && steps.length >= 20,
    )
    if (affectedOnly && snapshot) {
      const dirtyFiles = Object.keys(snapshot.dirtyOids)
      if (dirtyFiles.length === 0) {
        return {
          exitCode: 0,
          stdout:
            '[check] --affected: working tree is clean (0 checks to run).\n',
          stderr: '',
        }
      }
      steps = filterAffectedSteps(steps, dirtyFiles, cache)
      exclusiveSteps = []
    }
    const orderedSteps = sortStepsLpt(steps, inferStepLabel, cache.timings)

    const stdoutChunks: string[] = []
    const stderrChunks: string[] = []
    const failedLabels: string[] = []
    const advisoryFailures: string[] = []
    const advisorySkipped: string[] = []

    const session = createCheckExecutionSession({
      repoRoot,
      snapshot,
      cache,
      allowVerdictCache: !req.noCache,
      maxWorkers: workerWidth,
      enableWorkers: true,
      enableNativeTriggerScan: false,
      existingPool: pool,
    })
    setActiveCheckSession(session)
    try {
      await runPoolLocal(orderedSteps, workerWidth, async step => {
        const r = await step()
        if (r.output) {
          stdoutChunks.push(
            r.output.endsWith('\n') ? r.output : `${r.output}\n`,
          )
        }
        if (r.skipped) {
          if (r.advisorySkipped) {
            advisorySkipped.push(r.label)
          } else {
            skippedRelease += 1
          }
        }
        if (!r.ok) {
          if (step.advisory === true) {
            advisoryFailures.push(r.label)
          } else {
            failedLabels.push(r.label)
          }
        }
      })
      session.setExclusiveMode(true)
      await runPoolLocal(exclusiveSteps, 1, async step => {
        const r = await step()
        if (r.output) {
          stdoutChunks.push(
            r.output.endsWith('\n') ? r.output : `${r.output}\n`,
          )
        }
        if (!r.ok) {
          if (step.advisory === true) {
            advisoryFailures.push(r.label)
          } else {
            failedLabels.push(r.label)
          }
        }
      })
    } finally {
      setActiveCheckSession(undefined)
      if (cache.dirty) {
        setImmediate(() => {
          saveCheckEngineCache(repoRoot, cache)
        })
      }
    }

    return formatDaemonSummary({
      stdoutChunks,
      stderrChunks,
      failedLabels,
      advisoryFailures,
      advisorySkipped,
      skippedRelease,
    })
  }

  server.on('connection', socket => {
    bumpIdleTimer()
    let buffer = ''
    socket.on('data', chunk => {
      buffer += chunk.toString('utf8')
      const nl = buffer.indexOf('\n')
      if (nl < 0) {
        return
      }
      const line = buffer.slice(0, nl)
      let req: DaemonRequest
      try {
        req = JSON.parse(line) as DaemonRequest
      } catch {
        socket.end()
        return
      }
      foregroundActive += 1
      queue = queue
        .then(async () => {
          bumpIdleTimer()
          const res = await handleRequest(req)
          socket.end(`${JSON.stringify(res)}\n`)
        })
        .catch(error => {
          const message = error instanceof Error ? error.message : String(error)
          socket.end(
            `${JSON.stringify({ exitCode: 1, stdout: '', stderr: `${message}\n` })}\n`,
          )
        })
        .finally(() => {
          foregroundActive -= 1
        })
    })
  })

  attachFsWatcher()
  server.listen(sockPath)
  bumpIdleTimer()
  process.on('SIGINT', () => {
    void shutdown()
  })
  process.on('SIGTERM', () => {
    void shutdown()
  })
  return server
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Start the persistent warm local check daemon (vowen-checkd) over .cache/vowen/checkd.sock',
  help: 'Usage: node .vowen/scripts/checks/daemon-server.mts [--json]',
  json: 'result',
  intents: ['start vowen check daemon', 'run local checkd server'],
}

if (isMainModule(import.meta.url)) {
  runMain(() => {
    startCheckDaemon(REPO_ROOT)
  }, SCRIPT_META)
}
