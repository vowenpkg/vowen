import { sharedConfigRepoVowenJsonPath } from '../../paths/util.mts'
/**
 * @file Allowlist parsing + matching for the path-hygiene gate. Loads
 *   `pathsAllowlist` from the vowen's canonical
 *   `.config/repo/vowen.json` (JSON, not YAML, per the "JSON not
 *   YAML for our own configs" rule). `snippetHash` produces a
 *   whitespace-insensitive, 12-hex-char SHA-256 prefix used as a drift-tolerant
 *   key in allowlist entries. `isAllowlisted` matches a finding against any
 *   combination of `rule` / `file` / `pattern` / `line` / `snippet_hash`
 *   filters; the line/hash check is OR'd so reformatting that shifts the line
 *   still matches via the hash.
 */

import crypto from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import type { AllowlistEntry, Finding } from './types.mts'

/**
 * Locate the `vowen.json` that owns `pathsAllowlist`. Accepted
 * locations match the rest of the vowen's resolution: the segregated
 * `.config/repo/` tier (where per-repo settings live) first, then the pre-move
 * loose location for a member that has not migrated its config yet — read-only
 * fallback, nothing is ever written there, then the legacy root-level dotfile.
 * Returns `undefined` when no candidate exists on disk.
 */
export function resolveAllowlistConfigPath(
  repoRoot: string,
): string | undefined {
  const candidates = [
    sharedConfigRepoVowenJsonPath(repoRoot),
    path.join(repoRoot, '.config', 'vowen.json'), // loose-config-ref: allow -- migration read
    path.join(repoRoot, '.vowen.json'),
  ]
  for (let i = 0, { length } = candidates; i < length; i += 1) {
    const candidate = candidates[i]!
    if (existsSync(candidate)) {
      return candidate
    }
  }
  return undefined
}

/**
 * Read the raw `pathsAllowlist` array out of a config file. Returns `undefined`
 * when the file is unreadable, the JSON is malformed, or the key is absent. A
 * present-but-wrong-shape key gets a stderr note so the mistake is visible
 * without blowing up the whole gate.
 */
export function readAllowlistArray(configPath: string): unknown[] | undefined {
  let raw: string
  try {
    raw = readFileSync(configPath, 'utf8')
  } catch {
    return undefined
  }
  let cfg: { pathsAllowlist?: unknown | undefined }
  try {
    cfg = JSON.parse(raw)
  } catch {
    return undefined
  }
  const arr = cfg.pathsAllowlist
  if (arr === undefined) {
    return undefined
  }
  if (!Array.isArray(arr)) {
    process.stderr.write(
      `[check-paths-are-canonical] pathsAllowlist in ${configPath} must be an array; ignoring.\n`,
    )
    return undefined
  }
  return arr
}

/**
 * Narrow one raw allowlist element into an `AllowlistEntry`. `reason` is
 * required; every optional filter is copied only when it carries the right
 * primitive type. Returns `undefined` for a bad shape after writing a stderr
 * note that names the offending index.
 */
export function toAllowlistEntry(
  raw: unknown,
  index: number,
  configPath: string,
): AllowlistEntry | undefined {
  if (typeof raw !== 'object' || raw === null) {
    process.stderr.write(
      `[check-paths-are-canonical] pathsAllowlist[${index}] in ${configPath} is not an object; skipping.\n`,
    )
    return undefined
  }
  const obj = raw as Record<string, unknown>
  if (typeof obj['reason'] !== 'string' || obj['reason'].length === 0) {
    process.stderr.write(
      `[check-paths-are-canonical] pathsAllowlist[${index}] in ${configPath} missing required \`reason\`; skipping.\n`,
    )
    return undefined
  }
  const entry: AllowlistEntry = { reason: obj['reason'] }
  if (typeof obj['file'] === 'string') {
    entry.file = obj['file']
  }
  if (typeof obj['pattern'] === 'string') {
    entry.pattern = obj['pattern']
  }
  if (typeof obj['rule'] === 'string') {
    entry.rule = obj['rule']
  }
  if (typeof obj['line'] === 'number') {
    entry.line = obj['line']
  }
  if (typeof obj['snippet_hash'] === 'string') {
    entry.snippet_hash = obj['snippet_hash']
  }
  return entry
}

/**
 * Read `pathsAllowlist` from the vowen's canonical `vowen.json`
 * (primary under `.config/repo/`, the pre-move loose location as a read-only
 * migration fallback, legacy root-level dotfile last). Returns `[]` when the
 * config is absent, has no `pathsAllowlist` key, or the key is empty.
 * `reason` is required per entry; bad shapes are dropped with a stderr note
 * rather than blowing up the whole gate.
 */
export const loadAllowlist = (repoRoot: string): AllowlistEntry[] => {
  const configPath = resolveAllowlistConfigPath(repoRoot)
  if (!configPath) {
    return []
  }
  const arr = readAllowlistArray(configPath)
  if (!arr) {
    return []
  }
  const out: AllowlistEntry[] = []
  for (let i = 0, { length } = arr; i < length; i += 1) {
    const entry = toAllowlistEntry(arr[i], i, configPath)
    if (entry) {
      out.push(entry)
    }
  }
  return out
}

/**
 * Stable, normalized snippet hash. Whitespace-insensitive so trivial
 * reformatting, indent change, trailing comma, line wrap, doesn't invalidate an
 * allowlist entry, but content-changing edits do. The hash exposes only the
 * first 12 hex chars (~48 bits) which is plenty for collision-resistance within
 * a single repo's finding set and keeps the config entry readable.
 */
export const snippetHash = (snippet: string): string => {
  const normalized = snippet.replace(/\s+/g, ' ').trim()
  return crypto
    .createHash('sha256')
    .update(normalized)
    .digest('hex')
    .slice(0, 12)
}

/**
 * Allowlist matching trades off two failure modes:
 *
 * - Drift via reformatting (a line shift breaks an entry, the finding
 *   re-surfaces, developers suppress it with a new entry).
 * - Stealth allowlisting (an entry pinned to "anywhere in this file" silently
 *   exempts unrelated future violations).
 *
 * Strategy: exact line match OR `snippet_hash` match (whitespace- normalized
 * SHA-256, first 12 hex). Either is sufficient. Lines stay exact (was ±2; the
 * slack let reformatting silently slide), and `snippet_hash` provides
 * reformatting-tolerant matching that's still tied to the literal text —
 * paste-and-edit cheating would change the hash. If neither `line` nor
 * `snippet_hash` is provided, the entry matches purely by `rule` + `file` +
 * `pattern` (file-level exempt; use sparingly and always pair with a precise
 * `pattern`).
 */
export const isAllowlisted = (
  finding: Finding,
  allowlist: readonly AllowlistEntry[],
): boolean =>
  allowlist.some(entry => {
    if (entry.rule && entry.rule !== finding.rule) {
      return false
    }
    if (entry.file && !finding.file.includes(entry.file)) {
      return false
    }
    if (entry.pattern && !finding.snippet.includes(entry.pattern)) {
      return false
    }
    const lineProvided = entry.line !== undefined
    const hashProvided =
      typeof entry.snippet_hash === 'string' && entry.snippet_hash.length > 0
    if (lineProvided || hashProvided) {
      const lineMatches = lineProvided && entry.line === finding.line
      const hashMatches =
        hashProvided && entry.snippet_hash === snippetHash(finding.snippet)
      if (!(lineMatches || hashMatches)) {
        return false
      }
    }
    return true
  })
