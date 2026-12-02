/**
 * @file SkillSpector worker scheduling, content-digest receipt caching, and
 *   changed-skill selection. Ports SocketDev/workflows#47 (largest-first
 *   parallel workers) and #51 (skip unchanged passing skills).
 */

import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

export type SkillScanPlanState = 'full-scan' | 'incremental-scan' | 'skip-all'

export interface SkillReceiptEntry {
  readonly backportSha: string
  readonly digest: string
  readonly passedAt: number
  readonly toolPin: string
}

export interface SkillReceiptStore {
  readonly entries: Record<string, SkillReceiptEntry>
  readonly version: 1
}

export interface SkillScanPlan {
  readonly cachedSkipped: string[]
  readonly digests: Record<string, string>
  readonly state: SkillScanPlanState
  readonly toScan: string[]
}

export const DEFAULT_OSV_TTL_MS = 24 * 60 * 60 * 1000

/**
 * Resolve SkillSpector worker count from `--workers=N`,
 * `VOWEN_SKILLSPECTOR_WORKERS`, or `min(parallelism, CI ? 2 : 4)`.
 */
export function resolveSkillSpectorConcurrency(options?: {
  readonly argv?: readonly string[] | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly isCi?: boolean | undefined
  readonly parallelism?: number | undefined
}): number {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const argv = opts.argv ?? process.argv
  const env = opts.env ?? process.env
  const argFlag = argv.find(a => a.startsWith('--workers='))
  const raw = argFlag
    ? argFlag.slice('--workers='.length)
    : env['VOWEN_SKILLSPECTOR_WORKERS']
  if (raw !== undefined && /^\d+$/u.test(raw)) {
    const parsed = Number.parseInt(raw, 10)
    return Math.min(Math.max(parsed, 1), 16)
  }
  const cpus = Math.max(1, opts.parallelism ?? os.availableParallelism())
  const isCi = opts.isCi ?? Boolean(env['CI'])
  return Math.min(cpus, isCi ? 2 : 4)
}

/**
 * Total byte size of regular files inside `directory` (recursive).
 */
export async function measureDirectoryBytes(directory: string): Promise<number> {
  let total = 0
  let entries
  try {
    entries = await fs.readdir(directory, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === 'node_modules') {
      continue
    }
    const child = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      total += await measureDirectoryBytes(child)
    } else if (entry.isFile()) {
      try {
        total += (await fs.stat(child)).size
      } catch {
        // Ignore transient stat failures; size is a scheduling hint.
      }
    }
  }
  return total
}

/**
 * Sort skill directories largest-first so heavy skills start immediately and
 * do not form a long tail at the end of the worker pool.
 */
export async function sortSkillDirectoriesBySize(
  directories: readonly string[],
): Promise<string[]> {
  const measured = await Promise.all(
    directories.map(async directory => ({
      bytes: await measureDirectoryBytes(directory),
      directory,
    })),
  )
  measured.sort(
    (a, b) =>
      b.bytes - a.bytes || a.directory.localeCompare(b.directory, 'en-US'),
  )
  return measured.map(item => item.directory)
}

/**
 * Execute `worker` across `items` with at most `concurrency` active promises,
 * returning results in the exact order of `items`.
 */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) {
    return []
  }
  const limit = Math.min(Math.max(1, concurrency), items.length)
  const results = new Array<R>(items.length)
  let nextIndex = 0

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const current = nextIndex
      nextIndex += 1
      results[current] = await worker(items[current]!, current)
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()))
  return results
}

/**
 * Compute a deterministic SHA-256 content digest for a skill directory bound to
 * the scanner pin, backport patch hash, and platform. Fails safe (returns
 * `unsafeReason`) if symlinks or nested `.git` submodules are present.
 */
export async function computeSkillContentDigest(options: {
  readonly backportSha: string
  readonly directory: string
  readonly platformKey: string
  readonly toolPin: string
}): Promise<{ readonly digest: string; readonly unsafeReason?: string }> {
  const opts = { __proto__: null, ...options } as typeof options
  const hash = createHash('sha256')
  hash.update(`pin:${opts.toolPin}\0patch:${opts.backportSha}\0platform:${opts.platformKey}\0`)

  async function walk(dir: string): Promise<string | undefined> {
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return 'unreadable-directory'
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, 'en-US'))
    for (const entry of entries) {
      if (entry.name === 'node_modules') {
        continue
      }
      if (entry.name === '.git') {
        return 'git-submodule-present'
      }
      if (entry.isSymbolicLink()) {
        return 'symlink-present'
      }
      const full = path.join(dir, entry.name)
      const rel = path.relative(opts.directory, full).split(path.sep).join('/')
      if (entry.isDirectory()) {
        hash.update(`D:${rel}\0`)
        const nested = await walk(full)
        if (nested) {
          return nested
        }
      } else if (entry.isFile()) {
        hash.update(`F:${rel}\0`)
        hash.update(await fs.readFile(full))
        hash.update('\0')
      }
    }
    return undefined
  }

  const unsafeReason = await walk(opts.directory)
  if (unsafeReason) {
    return { digest: '', unsafeReason }
  }
  return { digest: hash.digest('hex') }
}

export function readSkillReceipts(receiptPath: string): SkillReceiptStore {
  if (!existsSync(receiptPath)) {
    return { entries: {}, version: 1 }
  }
  try {
    const parsed = JSON.parse(readFileSync(receiptPath, 'utf8')) as unknown
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      (parsed as SkillReceiptStore).version !== 1 ||
      typeof (parsed as SkillReceiptStore).entries !== 'object' ||
      (parsed as SkillReceiptStore).entries === null
    ) {
      return { entries: {}, version: 1 }
    }
    return parsed as SkillReceiptStore
  } catch {
    return { entries: {}, version: 1 }
  }
}

export async function writeSkillReceipts(
  receiptPath: string,
  store: SkillReceiptStore,
): Promise<void> {
  mkdirSync(path.dirname(receiptPath), { recursive: true })
  const tmpPath = `${receiptPath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  await fs.writeFile(tmpPath, JSON.stringify(store, undefined, 2))
  await fs.rename(tmpPath, receiptPath)
}

export function isPassingSkillReport(output: string, code: number): boolean {
  if (code !== 0) {
    return false
  }
  try {
    const parsed = JSON.parse(output) as Record<string, unknown>
    const completeness = parsed['analysis_completeness'] as
      | Record<string, unknown>
      | undefined
    return (
      Array.isArray(parsed['issues']) &&
      parsed['issues'].length === 0 &&
      parsed['execution_successful'] === true &&
      completeness?.['is_complete'] === true
    )
  } catch {
    return false
  }
}

export async function planSkillScans(options: {
  readonly backportSha: string
  readonly directories: readonly string[]
  readonly forceFull: boolean
  readonly gitattributesDirty?: boolean | undefined
  readonly nowMs?: number | undefined
  readonly osvTtlMs: number
  readonly platformKey: string
  readonly receipts: SkillReceiptStore
  readonly repoRoot: string
  readonly toolPin: string
}): Promise<SkillScanPlan> {
  const opts = { __proto__: null, ...options } as typeof options
  if (opts.forceFull || opts.gitattributesDirty || opts.osvTtlMs <= 0) {
    return {
      cachedSkipped: [],
      digests: {},
      state: 'full-scan',
      toScan: [...opts.directories],
    }
  }
  const nowMs = opts.nowMs ?? Date.now()
  const toScan: string[] = []
  const cachedSkipped: string[] = []
  const digests: Record<string, string> = {}

  const computed = await Promise.all(
    opts.directories.map(async directory => ({
      directory,
      result: await computeSkillContentDigest({
        backportSha: opts.backportSha,
        directory,
        platformKey: opts.platformKey,
        toolPin: opts.toolPin,
      }),
    })),
  )

  for (const { directory, result } of computed) {
    const rel = path.relative(opts.repoRoot, directory).split(path.sep).join('/')
    if (result.unsafeReason || !result.digest) {
      toScan.push(directory)
      continue
    }
    digests[rel] = result.digest
    const receipt = opts.receipts.entries[rel]
    const fresh =
      receipt !== undefined &&
      receipt.digest === result.digest &&
      receipt.toolPin === opts.toolPin &&
      receipt.backportSha === opts.backportSha &&
      nowMs - receipt.passedAt < opts.osvTtlMs
    if (fresh) {
      cachedSkipped.push(directory)
    } else {
      toScan.push(directory)
    }
  }

  const state: SkillScanPlanState =
    toScan.length === 0
      ? 'skip-all'
      : cachedSkipped.length > 0
        ? 'incremental-scan'
        : 'full-scan'

  return { cachedSkipped, digests, state, toScan }
}
