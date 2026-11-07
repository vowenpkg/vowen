/**
 * @file Shared engine for the doc-location guards. plan-location-guard and
 *   report-location-guard gate the same failure mode — a working document
 *   (plan / report) written to a committable path instead of the untracked
 *   `<repo-root>/.claude/<dir>/` home — and differ only in the directory
 *   name, the filename/heading token lists, the bare-dir rule, and the block
 *   message. They share this ONE classifier + check factory so the two can
 *   never drift.
 */

import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { block, editGuard } from './guard.mts'
import { bypassPhrasePresent } from './transcript.mts'

import type { GuardCheck } from './guard.mts'

export interface DocLocationGuardConfig {
  /**
   * Also block a bare `<dirName>/` outside `.claude/` (the report guard's
   * extra rule — a tracked top-level `reports/` tree). Defaults to false.
   */
  readonly bareDirBlocked?: boolean | undefined
  /**
   * Build the stderr message for a blocked write. Receives the offending
   * file path and the classification label.
   */
  readonly blockMessage: (filePath: string, classification: string) => string
  readonly bypassPhrase: string
  /**
   * The canonical `.claude/<dirName>/` home: 'plans' or 'reports'.
   */
  readonly dirName: string
  /**
   * Filename-stem tokens that mark a doc as this guard's shape.
   */
  readonly filenameTokens: readonly string[]
  /**
   * First-heading tokens that mark a doc as this guard's shape.
   */
  readonly headingTokens: readonly string[]
}

/**
 * Lowercased filename without extension. Empty string for paths without a
 * basename.
 */
export function basenameStem(filePath: string): string {
  const base = path.basename(filePath)
  const dot = base.lastIndexOf('.')
  const stem = dot > 0 ? base.slice(0, dot) : base
  return stem.toLowerCase()
}

/**
 * Classify the target path against the `.claude/<dirName>/` storage rule.
 * Returns:
 *
 * - `allowed-root-claude-<dirName>` — under the first (root-most)
 *   `.claude/<dirName>/`
 * - `blocked-docs-<dirName>` — under any `docs/<dirName>/`
 * - `blocked-sub-claude-<dirName>` — under a sub-package `.claude/<dirName>/` (a
 *   second, deeper `.claude/<dirName>/`, or one nested under `packages/` /
 *   `apps/` / `crates/`)
 * - `blocked-bare-<dirName>` — under a bare `<dirName>/` outside `.claude/` (only
 *   when `bareDirBlocked`)
 * - `irrelevant` — none of the above
 *
 * Purely lexical on the resolved path. It does NOT walk for a repo root: the
 * keel rule applies to any matching path regardless of repo context —
 * including a script under /tmp writing into a project tree.
 */
// Package-container directories: a `.claude/<dirName>/` sitting under one of
// these belongs to a sub-package, not the repo operator.
const SUB_PACKAGE_PREFIXES: readonly string[] = [
  '/packages/',
  '/apps/',
  '/crates/',
]

/**
 * Index of the first `<first>/<second>` adjacent segment pair at or after
 * `from`, or `-1` when the path has none. The pair must have a segment after
 * it, so a path ENDING in the pair does not count as being under it.
 */
function docSegmentPairIndex(
  segs: readonly string[],
  first: string,
  second: string,
  from: number,
): number {
  for (let i = from; i < segs.length - 1; i += 1) {
    if (segs[i] === first && segs[i + 1] === second) {
      return i
    }
  }
  return -1
}

/**
 * Whether `dirName` appears as a non-final path segment, a bare `<dirName>/`
 * directory somewhere in the path.
 */
function hasBareDocDirSegment(
  segs: readonly string[],
  dirName: string,
): boolean {
  for (let i = 0; i < segs.length - 1; i += 1) {
    if (segs[i] === dirName) {
      return true
    }
  }
  return false
}

/**
 * Whether the path leading up to `claudeIdx` runs through a package container,
 * which makes the `.claude/<dirName>/` there a sub-package dir.
 */
function isUnderSubPackage(
  segs: readonly string[],
  claudeIdx: number,
): boolean {
  const prefix = segs.slice(0, claudeIdx).join('/')
  for (let i = 0, { length } = SUB_PACKAGE_PREFIXES; i < length; i += 1) {
    if (prefix.includes(SUB_PACKAGE_PREFIXES[i]!)) {
      return true
    }
  }
  return false
}

export function classifyDocPath(
  filePath: string,
  dirName: string,
  bareDirBlocked = false,
): string {
  const segs = normalizePath(filePath).split('/')

  // Find the FIRST `.claude/<dirName>/` segment pair vs any DEEPER one. The
  // one nearest the root is the canonical operator dir; anything deeper
  // (`<pkg>/.claude/<dirName>/`) is a sub-package dir and is forbidden.
  const firstClaudeIdx = docSegmentPairIndex(segs, '.claude', dirName, 0)
  if (firstClaudeIdx !== -1) {
    // A SECOND `.claude/<dirName>/` deeper than the first, or a first one
    // nested under a package container, is a sub-package dir either way.
    const deeperClaudeIdx = docSegmentPairIndex(
      segs,
      '.claude',
      dirName,
      firstClaudeIdx + 2,
    )
    if (deeperClaudeIdx !== -1 || isUnderSubPackage(segs, firstClaudeIdx)) {
      return `blocked-sub-claude-${dirName}`
    }
    return `allowed-root-claude-${dirName}`
  }

  if (docSegmentPairIndex(segs, 'docs', dirName, 0) !== -1) {
    return `blocked-docs-${dirName}`
  }

  // A bare `<dirName>/` not under `.claude/`, already handled above.
  if (bareDirBlocked && hasBareDocDirSegment(segs, dirName)) {
    return `blocked-bare-${dirName}`
  }

  return 'irrelevant'
}

/**
 * True when the doc's first non-blank line is a markdown heading whose words
 * include one of `headingTokens`.
 */
export function contentLooksLikeDoc(
  content: string | undefined,
  headingTokens: readonly string[],
): boolean {
  if (!content) {
    return false
  }
  // First non-blank line.
  let firstLine = ''
  const lines = content.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const trimmed = lines[i]!.trim()
    if (trimmed) {
      firstLine = trimmed.toLowerCase()
      break
    }
  }
  if (!firstLine.startsWith('#')) {
    return false
  }
  return headingTokens.some(token => firstLine.includes(token))
}

/**
 * True when the filename stem contains one of `filenameTokens`.
 */
export function filenameLooksLikeDoc(
  filePath: string,
  filenameTokens: readonly string[],
): boolean {
  const stem = basenameStem(filePath)
  if (!stem) {
    return false
  }
  return filenameTokens.some(token => stem.includes(token))
}

/**
 * Build a doc-location editGuard check: block a `.md` Edit/Write whose path
 * classifies as blocked AND whose filename or opening heading matches the
 * guard's doc shape, unless the bypass phrase appears in a recent user turn.
 * The shape heuristic is intentionally narrow — an unrelated doc that merely
 * lives under a blocked dir passes through for the human to judge.
 */
export function makeDocLocationCheck(
  config: DocLocationGuardConfig,
): GuardCheck {
  const {
    bareDirBlocked = false,
    blockMessage,
    bypassPhrase,
    dirName,
    filenameTokens,
    headingTokens,
  } = { __proto__: null, ...config } as typeof config
  return editGuard((filePath, content, payload) => {
    // Only target markdown files.
    if (!filePath.toLowerCase().endsWith('.md')) {
      return undefined
    }

    const classification = classifyDocPath(filePath, dirName, bareDirBlocked)
    if (!classification.startsWith('blocked-')) {
      return undefined
    }

    // Apply the doc-shape heuristic (filename OR opening heading). If
    // neither fires, this is probably a coincidence — let it through and
    // let the human decide.
    const looksLikeDoc =
      filenameLooksLikeDoc(filePath, filenameTokens) ||
      contentLooksLikeDoc(content, headingTokens)
    if (!looksLikeDoc) {
      return undefined
    }

    if (bypassPhrasePresent(payload.transcript_path, bypassPhrase)) {
      return undefined
    }

    return block(blockMessage(filePath, classification))
  })
}
