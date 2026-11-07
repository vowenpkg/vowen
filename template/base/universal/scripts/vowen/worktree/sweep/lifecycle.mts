import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import { safeDelete } from '@fleet/lib-stable/fs/safe'
import path from 'node:path'
import process from 'node:process'
import { errorMessage } from '@fleet/lib-stable/errors/message'

import {
  MILLISECONDS_PER_HOUR,
  MILLISECONDS_PER_MINUTE,
} from '@fleet/lib-stable/constants/time'
import { processLock } from '@fleet/lib-stable/process/lock-instance'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import {
  readCadenceStamp,
  shouldRunCadence,
  writeCadenceStamp,
} from '../../prepare-cadence.mts'
import {
  listSweepWorktreePaths,
  sweepWorktrees,
} from '../../worktree-sweep.mts'
import { readWorktreeSweepQueue, writeWorktreeSweepCursor } from './queue.mts'

export interface WorktreeSweepLifecycleConfig {
  repoRoot: string
  reason: 'visit' | 'land'
  targetRef?: string | undefined
  candidatePath?: string | undefined
}

export interface WorktreeSweepLifecycleResult {
  complete: boolean
  errors: string[]
  removed: number
  retrySoon: boolean
}

interface WorktreeSweepLifecycleOptions {
  sweep?: typeof sweepWorktrees | undefined
  resolveGit?: typeof readSweepGit | undefined
  now?: (() => number) | undefined
  listPaths?: ((repoRoot: string) => Promise<string[]>) | undefined
}

async function readSweepGit(repoRoot: string, args: string[]): Promise<string> {
  const result = await spawn('git', args, {
    cwd: repoRoot,
    stdio: 'pipe',
    stdioString: true,
    timeout: 500,
  })
  return result.stdout.trim()
}

async function readSweepTargets(filePath: string): Promise<string[]> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(filePath, 'utf8'))
    if (
      Array.isArray(parsed) &&
      parsed.every(value => typeof value === 'string')
    ) {
      return [...new Set([...parsed, ''])]
    }
  } catch {
    return ['']
  }
  return ['']
}

async function rememberSweepTarget(
  stateDir: string,
  targetRef: string,
): Promise<void> {
  const pendingDir = path.join(stateDir, 'pending')
  await fs.mkdir(pendingDir, { recursive: true })
  const name = crypto.createHash('sha256').update(targetRef).digest('hex')
  const pendingPath = path.join(pendingDir, name)
  const temporaryPath = `${pendingPath}.${crypto.randomUUID()}`
  try {
    await fs.writeFile(temporaryPath, targetRef)
    await fs.rename(temporaryPath, pendingPath)
  } finally {
    await safeDelete(temporaryPath, { cwd: pendingDir })
  }
}

async function consumeSweepTargets(config: {
  stateDir: string
  targetsPath: string
  stampPath: string
}): Promise<string[]> {
  const { stateDir, targetsPath, stampPath } = config
  const targets = await readSweepTargets(targetsPath)
  const pendingDir = path.join(stateDir, 'pending')
  let names: string[]
  try {
    names = await fs.readdir(pendingDir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return targets
    }
    throw error
  }
  const pendingPaths: string[] = []
  for (let i = 0, { length } = names; i < length; i += 1) {
    const name = names[i]!
    if (!/^[a-f0-9]{64}$/.test(name)) {
      continue
    }
    const pendingPath = path.join(pendingDir, name)
    const target = await fs.readFile(pendingPath, 'utf8')
    if (target) {
      targets.push(target)
    }
    pendingPaths.push(pendingPath)
  }
  const uniqueTargets = [...new Set(targets)]
  await fs.writeFile(targetsPath, JSON.stringify(uniqueTargets))
  if (pendingPaths.length) {
    writeCadenceStamp(stampPath, 0)
  }
  for (let i = 0, { length } = pendingPaths; i < length; i += 1) {
    const pendingPath = pendingPaths[i]!
    await safeDelete(pendingPath, { cwd: pendingDir })
  }
  return uniqueTargets
}

interface LifecycleSweepPass {
  lifecycle: WorktreeSweepLifecycleConfig
  sweep: typeof sweepWorktrees
  targets: string[]
  targetsPath: string
  cursorPath: string
  paths: string[]
}

async function executeLifecycleSweep(config: LifecycleSweepPass): Promise<{
  complete: boolean
  retrySoon: boolean
  removed: number
  errors: string[]
}> {
  const { lifecycle, sweep, targets, targetsPath, cursorPath, paths } = config
  const deadline = Date.now() + 50_000
  let complete = true
  let retrySoon = false
  let removed = 0
  const errors: string[] = []
  const pending = await readWorktreeSweepQueue({
    cursorPath,
    paths,
    targets:
      lifecycle.reason === 'visit' ? targets : [lifecycle.targetRef ?? ''],
  })
  for (const task of pending) {
    const { targetRef, candidatePath } = task
    if (targetRef && !targets.includes(targetRef)) {
      continue
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      complete = false
      break
    }
    const result = await sweep({
      repoRoot: lifecycle.repoRoot,
      fix: true,
      targetRef: targetRef || undefined,
      candidatePath,
      budgetMs: remaining,
    })
    removed += result.removed.length
    errors.push(
      ...result.errors
        .slice(0, Math.max(0, 20 - errors.length))
        .map(error => error.slice(0, 500)),
    )
    complete &&= result.errors.length === 0 || result.targetMissing === true
    retrySoon ||= result.verdicts.some(
      verdict =>
        verdict.keep === 'active' ||
        verdict.keep === 'current' ||
        verdict.keep === 'recently-edited',
    )
    if (targetRef && result.targetMissing) {
      targets.splice(targets.indexOf(targetRef), 1)
      await fs.writeFile(targetsPath, JSON.stringify(targets))
    }
    if (lifecycle.reason === 'visit') {
      await writeWorktreeSweepCursor(cursorPath, task)
    }
  }
  return { complete, retrySoon, removed, errors }
}

interface LifecycleSweepRecord extends Omit<LifecycleSweepPass, 'paths'> {
  listPaths: () => Promise<string[]>
}

async function recordLifecycleSweep(
  config: LifecycleSweepRecord,
  receiptPath: string,
) {
  const startedAt = Date.now()
  const identity = { pid: process.pid, startedAt }
  await fs.writeFile(
    receiptPath,
    JSON.stringify({ ...identity, status: 'running' }),
  )
  try {
    const result = await executeLifecycleSweep({
      ...config,
      paths: await config.listPaths(),
    })
    await fs.writeFile(
      receiptPath,
      JSON.stringify({
        ...identity,
        ...result,
        finishedAt: Date.now(),
        status: result.complete ? 'completed' : 'incomplete',
      }),
    )
    return result
  } catch (error) {
    await fs.writeFile(
      receiptPath,
      JSON.stringify({
        ...identity,
        finishedAt: Date.now(),
        status: 'failed',
        error: errorMessage(error).slice(0, 1000),
      }),
    )
    throw error
  }
}

function sweepVisitIsDue(config: {
  stampPath: string
  retryPath: string
  now: number
}): boolean {
  const checked = readCadenceStamp(config.stampPath)
  const retry = readCadenceStamp(config.retryPath)
  const ttlMs =
    retry !== undefined && retry === checked
      ? 5 * MILLISECONDS_PER_MINUTE
      : 6 * MILLISECONDS_PER_HOUR
  return shouldRunCadence(checked, config.now, ttlMs)
}

function writeSweepVisitStamp(config: {
  checkedAt: number
  retryPath: string
  retrySoon: boolean
  stampPath: string
}): void {
  writeCadenceStamp(config.retryPath, config.retrySoon ? config.checkedAt : 0)
  writeCadenceStamp(config.stampPath, config.checkedAt)
}

export async function sweepWorktreesOnLifecycle(
  config: WorktreeSweepLifecycleConfig,
  options: WorktreeSweepLifecycleOptions = {},
): Promise<WorktreeSweepLifecycleResult | undefined> {
  const deps = {
    __proto__: null,
    ...options,
  } as WorktreeSweepLifecycleOptions
  const resolveGit = deps.resolveGit ?? readSweepGit
  const now = deps.now ?? Date.now
  const commonDir = await resolveGit(config.repoRoot, [
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
  ])
  if (!commonDir || !path.isAbsolute(commonDir)) {
    return
  }
  const stateDir = path.join(commonDir, 'keel', 'worktree-sweep')
  const stampPath = path.join(stateDir, 'checked')
  const retryPath = path.join(stateDir, 'retry')
  const targetsPath = path.join(stateDir, 'targets.json')
  const cursorPath = path.join(stateDir, 'cursor.json')
  const lockPath = path.join(stateDir, 'lock')
  const receiptPath = path.join(stateDir, 'receipt.json')
  await fs.mkdir(stateDir, { recursive: true })
  if (config.reason === 'land' && config.targetRef) {
    await rememberSweepTarget(stateDir, config.targetRef)
    writeCadenceStamp(stampPath, 0)
  }
  let release: () => void
  try {
    release = await processLock.acquire(lockPath, {
      retries: 0,
      staleMs: 30_000,
      touchIntervalMs: 1000,
    })
  } catch {
    return
  }
  try {
    const targets = await consumeSweepTargets({
      stateDir,
      targetsPath,
      stampPath,
    })
    if (
      config.reason === 'visit' &&
      !sweepVisitIsDue({ stampPath, retryPath, now: now() })
    ) {
      return
    }
    const result = await recordLifecycleSweep(
      {
        lifecycle: config,
        sweep: deps.sweep ?? sweepWorktrees,
        targets,
        targetsPath,
        cursorPath,
        listPaths: async () =>
          config.candidatePath
            ? [config.candidatePath]
            : await (deps.listPaths ?? listSweepWorktreePaths)(config.repoRoot),
      },
      receiptPath,
    )
    if (config.reason === 'visit' && result.complete) {
      writeSweepVisitStamp({
        checkedAt: now(),
        retryPath,
        retrySoon: result.retrySoon,
        stampPath,
      })
    }
    return result
  } finally {
    release()
  }
}

export async function sweepWorktreesAfterMerge(
  repoRoot: string,
): Promise<WorktreeSweepLifecycleResult | undefined> {
  const targetRef = await readSweepGit(repoRoot, [
    'symbolic-ref',
    '--quiet',
    'HEAD',
  ])
  if (targetRef.startsWith('refs/heads/')) {
    return await sweepWorktreesOnLifecycle({
      repoRoot,
      reason: 'land',
      targetRef,
    })
  }
}
