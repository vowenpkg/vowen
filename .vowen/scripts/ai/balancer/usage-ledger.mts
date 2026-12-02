/**
 * @file What each served request consumed, recorded as it is served. Only the
 *   balancer knows it: transcripts carry no rung or credential to read back.
 */

import { appendFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { PROVIDER_ANTHROPIC } from '../../spend/offload.mts'

/**
 * Whose key sent it: the Anthropic floor forwards the client's own.
 */
export type CredentialOwner = 'client' | 'vowen'

export interface UsageEntry {
  readonly at: string
  readonly attribution?: 'dispatched-v1' | 'typed-judgment-v1' | undefined
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly credential: CredentialOwner
  readonly inputTokens: number
  readonly outputTokens: number
  readonly provider: string
  readonly wireModel: string
}

export interface LedgerTotals {
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly credential: CredentialOwner
  readonly inputTokens: number
  readonly outputTokens: number
  readonly provider: string
  readonly requests: number
  readonly wireModel: string
}

/**
 * Env var naming an alternate ledger root, so a test can point the running
 * proxy at a temp dir rather than writing to the operator's real cache.
 */
export const LEDGER_DIR_ENV = 'AI_BALANCER_LEDGER_DIR'

export function ledgerDir(
  homeDir: string = os.homedir(),
  env: NodeJS.ProcessEnv = process.env,
): string {
  const override = env[LEDGER_DIR_ENV]?.trim()
  return override
    ? override
    : path.join(homeDir, '.cache', 'socket-vowen', 'ai-balancer')
}

/**
 * One file per month, so old months age out by deletion, not by rewrite.
 */
export function ledgerFile(
  at: Date,
  homeDir: string = os.homedir(),
  env: NodeJS.ProcessEnv = process.env,
): string {
  const month = `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, '0')}`
  return path.join(ledgerDir(homeDir, env), `usage-${month}.jsonl`)
}

export function credentialOwnerFor(provider: string): CredentialOwner {
  return provider === PROVIDER_ANTHROPIC ? 'client' : 'vowen'
}

function numberAt(source: Record<string, unknown>, key: string): number {
  const value = source[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

export type ResponseUsage = Omit<
  UsageEntry,
  'at' | 'credential' | 'provider' | 'wireModel'
>

/**
 * Both wire shapes: Anthropic forwards untouched, OpenAI is translated.
 */
export function usageFromResponse(
  parsed: Record<string, unknown> | undefined,
): ResponseUsage | undefined {
  const usage = parsed?.['usage'] as Record<string, unknown> | undefined
  if (!usage) {
    return undefined
  }
  return {
    cacheReadTokens: numberAt(usage, 'cache_read_input_tokens'),
    cacheWriteTokens: numberAt(usage, 'cache_creation_input_tokens'),
    inputTokens:
      numberAt(usage, 'input_tokens') || numberAt(usage, 'prompt_tokens'),
    outputTokens:
      numberAt(usage, 'output_tokens') || numberAt(usage, 'completion_tokens'),
  }
}

/**
 * Never throws: a ledger write must not take a served response down with it.
 */
export interface LedgerAccess {
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly homeDir?: string | undefined
}

export function recordUsage(
  entry: UsageEntry,
  options?: LedgerAccess | undefined,
): boolean {
  const opts = { __proto__: null, ...options } as LedgerAccess
  try {
    const file = ledgerFile(
      new Date(entry.at),
      opts.homeDir ?? os.homedir(),
      opts.env ?? process.env,
    )
    mkdirSync(path.dirname(file), { recursive: true })
    appendFileSync(file, `${JSON.stringify(entry)}\n`, 'utf8')
    return true
  } catch {
    return false
  }
}

function parseLedgerEntry(line: string): UsageEntry | undefined {
  if (!line) {
    return undefined
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return undefined
  }
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as UsageEntry)
    : undefined
}

function ledgerEntryPredates(
  entry: UsageEntry,
  floor: number | undefined,
): boolean {
  if (floor === undefined || typeof entry.at !== 'string') {
    return false
  }
  const at = Date.parse(entry.at)
  return Number.isFinite(at) && at < floor
}

export function readLedgerEntries(
  options?: (LedgerAccess & { readonly since?: Date | undefined }) | undefined,
): UsageEntry[] {
  const opts = { __proto__: null, ...options } as LedgerAccess & {
    since?: Date | undefined
  }
  const dir = ledgerDir(opts.homeDir ?? os.homedir(), opts.env ?? process.env)
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  const floor = opts.since?.getTime()
  const out: UsageEntry[] = []
  for (let i = 0, { length } = names; i < length; i += 1) {
    const name = names[i]!
    if (!name.startsWith('usage-') || !name.endsWith('.jsonl')) {
      continue
    }
    let text: string
    try {
      text = readFileSync(path.join(dir, name), 'utf8')
    } catch {
      continue
    }
    const lines = text.split(/\r?\n/)
    for (let j = 0, count = lines.length; j < count; j += 1) {
      const entry = parseLedgerEntry(lines[j]!)
      if (entry && !ledgerEntryPredates(entry, floor)) {
        out.push(entry)
      }
    }
  }
  return out
}

/**
 * Keyed on payer too: one model on one provider bills two ways.
 */
export function totalsByRung(
  entries: readonly UsageEntry[],
): Map<string, LedgerTotals> {
  const out = new Map<string, LedgerTotals>()
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    const key = `${entry.provider} ${entry.wireModel} ${entry.credential}`
    const prior = out.get(key)
    out.set(key, {
      cacheReadTokens: (prior?.cacheReadTokens ?? 0) + entry.cacheReadTokens,
      cacheWriteTokens: (prior?.cacheWriteTokens ?? 0) + entry.cacheWriteTokens,
      credential: entry.credential,
      inputTokens: (prior?.inputTokens ?? 0) + entry.inputTokens,
      outputTokens: (prior?.outputTokens ?? 0) + entry.outputTokens,
      provider: entry.provider,
      requests: (prior?.requests ?? 0) + 1,
      wireModel: entry.wireModel,
    })
  }
  return out
}

/**
 * The figure a context cut moves: re-sent surface arrives as cache reads.
 */
export function promptTokensOf(totals: LedgerTotals): number {
  return totals.inputTokens + totals.cacheReadTokens + totals.cacheWriteTokens
}
