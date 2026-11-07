/*
 * @file Same-turn touched-path ledger shared by peer-path guards.
 */

import crypto from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { touchedFromBashDetailed } from './peer-paths-shell.mts'

// ── Same-turn touched-path ledger ──────────────────────────────────
//
// The transcript JSONL lags WITHIN a turn: a PreToolUse hook fires BEFORE the
// tool call it gates is appended to the transcript, so a second Edit to a file
// the session already edited this turn reads as untouched (readTouchedPaths
// walks only what's persisted). The parallel-agent guards then misread the
// session's OWN in-flight file as a concurrent agent's work and block it.
//
// The fix is a ledger the guard maintains itself: on each gated edit the hook
// appends the absolute target path to a per-session file under the OS temp dir;
// the next invocation unions that ledger into the touched set. Because the hook
// writes it synchronously, it never lags. Keyed by the transcript path (the
// session identity) so parallel sessions don't share a ledger. Append-only,
// newline-delimited; fail-open on any I/O error (a missing ledger just falls
// back to transcript-only authorship — the pre-existing behavior).

// Derive the ledger file path for a session. Returns undefined when there is no
// transcript path to key on, the caller then skips the ledger entirely.
export function touchedLedgerPath(
  transcriptPath: string | undefined,
): string | undefined {
  if (!transcriptPath) {
    return undefined
  }
  const key = crypto
    .createHash('sha256')
    .update(transcriptPath)
    .digest('hex')
    .slice(0, 16)
  return path.join(os.tmpdir(), 'socket-keel-touched', `${key}.paths`)
}

/**
 * Record an absolute path as touched-by-this-session in the per-session ledger.
 * Call this from a guard right before it ALLOWS an edit, so the next invocation
 * same turn, transcript not yet flushed, recognizes the file as the session's
 * own. No-op on missing transcript path or any I/O error (fail-open).
 */
export function recordTouchedPath(
  transcriptPath: string | undefined,
  absPath: string,
  options?: { via?: string | undefined } | undefined,
): void {
  const opts = { __proto__: null, ...options } as { via?: string | undefined }
  const ledger = touchedLedgerPath(transcriptPath)
  if (!ledger) {
    return
  }
  try {
    mkdirSync(path.dirname(ledger), { recursive: true })
    // Line format: `<abs>` (authored) or `<abs>\t<via>` (weaker provenance,
    // e.g. `add` for a git-add-derived entry). Readers split on the tab.
    const tag = opts.via ? `\t${opts.via}` : ''
    appendFileSync(ledger, `${path.resolve(absPath)}${tag}\n`)
  } catch {
    // Fail-open: an unwritable temp dir just means no same-turn memory.
  }
}

/**
 * Record every `git add|mv|rm <path>` target in a Bash command into the
 * per-session ledger. Closes the gitMv→Edit gap: a `git mv old new` in one Bash
 * call followed by an Edit to `new` in the same turn would otherwise read as
 * peer, because the transcript hasn't flushed the Bash call when the Edit's
 * PreToolUse hook fires. Recording the targets synchronously here means the
 * Edit's `readSessionTouchedPaths` sees `new` immediately. Reuses
 * `addTouchedFromBash` for the parsing (so `git -C <repo>` resolves correctly).
 * No-op on missing transcript path or any I/O error (fail-open).
 */
export function recordTouchedFromBash(
  transcriptPath: string | undefined,
  command: string,
): void {
  if (!touchedLedgerPath(transcriptPath)) {
    return
  }
  const detailed = touchedFromBashDetailed(command)
  for (const abs of detailed.authored) {
    recordTouchedPath(transcriptPath, abs)
  }
  for (const abs of detailed.staged) {
    // A git-add target is staged, not authored — tag it so the detailed
    // readers can keep the split without re-deriving it (and without the
    // circularity of reading authorship back out of add-derived entries).
    recordTouchedPath(transcriptPath, abs, { via: 'add' })
  }
}

/**
 * Read the per-session ledger into a set of absolute paths. Empty set on
 * missing ledger / transcript / read error.
 */
export function readLedgerPaths(
  transcriptPath: string | undefined,
): Set<string> {
  const detailed = readLedgerPathsDetailed(transcriptPath)
  const out = new Set<string>(detailed.authored)
  for (const p of detailed.staged) {
    out.add(p)
  }
  return out
}

/**
 * The per-session ledger split by line provenance: bare lines are
 * authored; `\tadd`-tagged lines are git-add-derived (staged, not
 * authored). Pre-tag ledgers, all bare, read as fully authored — the
 * pre-existing behavior.
 */
export function readLedgerPathsDetailed(transcriptPath: string | undefined): {
  authored: Set<string>
  staged: Set<string>
} {
  const authored = new Set<string>()
  const staged = new Set<string>()
  const ledger = touchedLedgerPath(transcriptPath)
  if (!ledger) {
    return { authored, staged }
  }
  let raw: string
  try {
    raw = readFileSync(ledger, 'utf8')
  } catch {
    return { authored, staged }
  }
  const lineList = raw.split(/\r?\n/)
  for (let i = 0, { length } = lineList; i < length; i += 1) {
    const line = lineList[i]!.trim()
    if (!line) {
      continue
    }
    const tab = line.indexOf('\t')
    if (tab === -1) {
      authored.add(line)
    } else {
      const p = line.slice(0, tab).trim()
      const via = line.slice(tab + 1).trim()
      if (p) {
        ;(via === 'add' ? staged : authored).add(p)
      }
    }
  }
  return { authored, staged }
}
