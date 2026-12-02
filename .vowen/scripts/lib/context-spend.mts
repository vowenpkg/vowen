/**
 * @file What the always-loaded surface costs in money. Every turn re-sends it,
 *   so a byte here is billed per turn rather than per session, which is what
 *   makes a few kilobytes worth hundreds of dollars a month.
 */

import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { isWalkable } from './opaque-dirs.mts'
import { resolveClaudeProjectsDir } from '../paths.mts'

export const DEFAULT_WINDOW_DAYS = 30

const MS_PER_DAY = 86_400_000

const DAYS_PER_MONTH = 30

const DAYS_PER_WEEK = 7

export interface TrackedUsage {
  readonly sessions: number
  readonly turns: number
  readonly windowDays: number
}

export interface CachePricing {
  readonly inputPerMtok: number
  readonly cacheRead: number
  readonly cacheWrite: number
}

export function defaultTranscriptDir(
  options?: { readonly homeDir?: string | undefined } | undefined,
): string {
  const { homeDir = os.homedir() } = {
    __proto__: null,
    ...options,
  } as { homeDir?: string | undefined }
  return resolveClaudeProjectsDir(homeDir)
}

/**
 * Sessions and assistant turns inside the window. Turns are the multiplier: a
 * session pays the surface once per turn, not once.
 */
interface TranscriptFile {
  readonly file: string
  readonly mtimeMs: number
  readonly size: number
}

/**
 * In-window transcripts, by stat alone. Nothing is read here, so the walk stays
 * cheap enough to run before deciding what the cache still covers.
 */
export function listTranscriptFiles(
  transcriptDir: string,
  windowDays: number,
  now: number,
): TranscriptFile[] {
  const out: TranscriptFile[] = []
  let dirs: string[]
  try {
    dirs = readdirSync(transcriptDir)
  } catch {
    return out
  }
  for (let i = 0, { length } = dirs; i < length; i += 1) {
    if (!isWalkable(dirs[i]!)) {
      continue
    }
    const dir = path.join(transcriptDir, dirs[i]!)
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      continue
    }
    for (let j = 0, count = names.length; j < count; j += 1) {
      const name = names[j]!
      if (!name.endsWith('.jsonl')) {
        continue
      }
      const file = path.join(dir, name)
      let stat
      try {
        stat = statSync(file)
      } catch {
        continue
      }
      if ((now - stat.mtimeMs) / MS_PER_DAY > windowDays) {
        continue
      }
      out.push({ file, mtimeMs: stat.mtimeMs, size: stat.size })
    }
  }
  return out
}

export function readTrackedUsage(
  transcriptDir: string,
  options?:
    | {
        readonly cacheFile?: string | undefined
        readonly now?: number | undefined
        readonly windowDays?: number | undefined
      }
    | undefined,
): TrackedUsage {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const windowDays = opts.windowDays ?? DEFAULT_WINDOW_DAYS
  const now = opts.now ?? Date.now()
  const cacheFile = opts.cacheFile
  const files = listTranscriptFiles(transcriptDir, windowDays, now)
  const cache = readUsageCache(cacheFile)
  const next: UsageCache = {
    version: USAGE_CACHE_VERSION,
    files: Object.create(null),
  }
  let turns = 0
  let recounted = 0
  for (let i = 0, { length } = files; i < length; i += 1) {
    const entry = files[i]!
    const key = `${entry.mtimeMs}:${entry.size}`
    const hit = cache?.files?.[entry.file]
    const count = hit?.key === key ? hit.turns : countAssistantTurns(entry.file)
    if (hit?.key !== key) {
      recounted += 1
    }
    next.files[entry.file] = { key, turns: count }
    turns += count
  }
  if (recounted > 0) {
    writeUsageCache(cacheFile, next)
  }
  return { sessions: files.length, turns, windowDays }
}

const USAGE_CACHE_VERSION = 1

interface UsageCache {
  version: number
  files: Record<string, { key: string; turns: number }>
}

/**
 * Per file rather than per run: one new session used to invalidate every count
 * and re-read gigabytes, where only that session's transcript actually changed.
 */
function readUsageCache(file: string | undefined): UsageCache | undefined {
  if (!file || !existsSync(file)) {
    return undefined
  }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as UsageCache
    return parsed?.version === USAGE_CACHE_VERSION && parsed.files
      ? parsed
      : undefined
  } catch {
    return undefined
  }
}

function writeUsageCache(file: string | undefined, cache: UsageCache): void {
  if (!file) {
    return
  }
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(cache), 'utf8')
  } catch {
    // A cache that cannot be written just means the next run recounts.
  }
}

const TURN_MARKER = Buffer.from('"role":"assistant"', 'utf8')

const CHUNK_BYTES = 4 << 20

const OVERLAP = TURN_MARKER.length - 1

/**
 * Searches the raw bytes: decoding gigabytes into JS strings to look for a
 * fixed ASCII marker costs more than the read does. The overlap carried between
 * chunks is one byte short of the marker, so a split occurrence still counts.
 */
export function countAssistantTurns(file: string): number {
  let fd: number
  try {
    fd = openSync(file, 'r')
  } catch {
    return 0
  }
  const buffer = Buffer.allocUnsafe(CHUNK_BYTES + OVERLAP)
  let count = 0
  let carried = 0
  try {
    for (;;) {
      const read = readSync(fd, buffer, {
        length: CHUNK_BYTES,
        offset: carried,
      })
      if (read <= 0) {
        break
      }
      const end = carried + read
      let at = buffer.indexOf(TURN_MARKER, 0)
      while (at !== -1 && at + TURN_MARKER.length <= end) {
        count += 1
        at = buffer.indexOf(TURN_MARKER, at + TURN_MARKER.length)
      }
      carried = Math.min(OVERLAP, end)
      buffer.copy(buffer, 0, end - carried, end)
    }
  } catch {
    // A truncated read counts what it saw rather than losing the file.
  } finally {
    closeSync(fd)
  }
  return count
}

/**
 * Monthly dollars a byte of always-loaded surface costs, at the observed rate.
 * The first turn of a session writes the cache, the rest read it.
 */
export function monthlyCostPerByte(
  usage: TrackedUsage,
  pricing: CachePricing,
  bytesPerToken: number,
): number {
  if (usage.turns <= 0 || usage.windowDays <= 0) {
    return 0
  }
  const scale = DAYS_PER_MONTH / usage.windowDays
  const writes = usage.sessions * scale
  const reads = Math.max(0, usage.turns - usage.sessions) * scale
  const perMtok = pricing.inputPerMtok
  const tokensPerByte = 1 / bytesPerToken
  return (
    (tokensPerByte / 1e6) *
    perMtok *
    (writes * pricing.cacheWrite + reads * pricing.cacheRead)
  )
}

export function monthlyCost(
  bytes: number,
  usage: TrackedUsage,
  pricing: CachePricing,
  bytesPerToken: number,
): number {
  return bytes * monthlyCostPerByte(usage, pricing, bytesPerToken)
}

/**
 * The surface a spend cap affords. Zero cost per byte means the usage window
 * saw no turns, so no cap can be derived and the caller keeps its own target.
 */
export function bytesForMonthlyBudget(
  usd: number,
  usage: TrackedUsage,
  pricing: CachePricing,
  bytesPerToken: number,
): number | undefined {
  const rate = monthlyCostPerByte(usage, pricing, bytesPerToken)
  return rate > 0 ? Math.floor(usd / rate) : undefined
}

export function weeklyToMonthly(usd: number): number {
  return (usd * DAYS_PER_MONTH) / DAYS_PER_WEEK
}
