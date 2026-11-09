import crypto from 'node:crypto'
import { mkdirSync, rmSync, statSync, utimesSync } from 'node:fs'
import fs from 'node:fs/promises'
import { spawn } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'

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

const MILLISECONDS_PER_MINUTE = 60_000
const MILLISECONDS_PER_HOUR = 60 * MILLISECONDS_PER_MINUTE

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function readSweepGit(repoRoot: string, args: string[]): Promise<string> {
  return await new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const output: Buffer[] = []
    const errors: Buffer[] = []
    child.stdout?.on('data', chunk => output.push(Buffer.from(chunk)))
    child.stderr?.on('data', chunk => errors.push(Buffer.from(chunk)))
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
    }, 500)
    child.once('error', error => {
      clearTimeout(timer)
      reject(error)
    })
    child.once('close', (code, signal) => {
      clearTimeout(timer)
      if (timedOut) {
        reject(
          Object.assign(new Error('git command timed out'), {
            code: 'ETIMEDOUT',
            stderr: Buffer.concat(errors),
          }),
        )
        return
      }
      if (code !== 0) {
        reject(
          Object.assign(new Error(`git exited with ${code ?? signal}`), {
            code: code ?? 1,
            stderr: Buffer.concat(errors),
          }),
        )
        return
      }
      resolve(Buffer.concat(output).toString('utf8').trim())
    })
  })
}

async function acquireWorktreeSweepLock(lockPath: string): Promise<() => void> {
  try {
    const stat = statSync(lockPath, { throwIfNoEntry: false })
    if (stat && Date.now() - stat.mtimeMs > 30_000) {
      rmSync(lockPath, { recursive: true, force: true })
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }
  }
  mkdirSync(lockPath)
  const timer = setInterval(() => {
    try {
      const now = Date.now() / 1000
      utimesSync(lockPath, now, now)
    } catch {}
  }, 1000)
  timer.unref()
  return () => {
    clearInterval(timer)
    try {
      rmSync(lockPath, { recursive: true, force: true })
    } catch {}
  }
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
    await fs.rm(temporaryPath, { force: true })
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
    await fs.rm(pendingPath, { force: true })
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
    release = await acquireWorktreeSweepLock(lockPath)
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
