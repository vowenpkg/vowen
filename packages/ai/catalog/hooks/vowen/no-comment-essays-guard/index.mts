#!/usr/bin/env node
// Blocks an edit that ADDS an over-long comment run, banner, or narration tell.

import { readFileSync } from 'node:fs'

import { walkComments } from '../_shared/ast/comments.mts'
import { splitLines } from '../_shared/ast/core.mts'
import { materializePostEditContent } from '../_shared/content/edit.mts'
import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'
import { verdictLine } from '../_shared/verdict.mts'

export const MAX_COMMENT_RUN = 2

export interface CommentSlopFinding {
  readonly kind: 'banner' | 'essay' | 'note' | 'pr-narrative' | 'step'
  readonly line: number
  readonly snippet: string
}

// A directive, license header or generated marker is structure, not prose.
const DIRECTIVE =
  /eslint-disable|oxlint-disable|@ts-expect-error|@ts-nocheck|@ts-ignore|c8 ignore|nolint|noinspection|@generated|DO NOT EDIT|copyright|licen[cs]e/i

// Three or more rule characters, optionally wrapped in comment markers.
const BANNER = /^[/*#\s-]*[=\-*_~]{3,}[/*#\s-]*$/

// A `*` continuation, a `/*` opener or a `*/` closer carries no prose.
const BLOCK_DELIMITER = /^(?:\/\*+|\*\/|\*)$/

// A JSDoc tag line such as `@param` is structure and resets the run.
const JSDOC_TAG = /^@\w+/

// Restating the next line under a label, numbered-procedure narration, and
// change-description prose that belongs in the commit message.
const TELLS: ReadonlyArray<{
  readonly kind: CommentSlopFinding['kind']
  readonly re: RegExp
}> = [
  // A label followed by a colon, not preceded by a letter.
  { kind: 'note', re: /(?:^|[^a-z])note:/i },
  { kind: 'step', re: /^\s*step\s+\d+[:.)]/i },
  {
    kind: 'pr-narrative',
    re: /^\s*(?:changes made|in this pr|this change|this pr)\b/i,
  },
]

// A `*.test.mts` style name, or any path segment that is a test directory.
const TEST_FILE =
  /(?:\.(?:spec|test|vitest)\.[cm]?[jt]sx?$)|(?:(?:^|\/)(?:__test__|__tests__|tests?)\/)/

// The guard parses JS/TS comment tokens; .gitignore and friends have none.
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|cts|jsx?|mts)$/u

export function isSourceFile(filePath: string): boolean {
  return SOURCE_FILE.test(filePath)
}

export function isTestFile(filePath: string): boolean {
  return TEST_FILE.test(filePath)
}

/**
 * Strips the per-line marker, so a run counts prose rather than decoration.
 */
export function cleanCommentLine(raw: string): string {
  return raw.replace(/^\s*\*\s?/, '').trim()
}

/**
 * A line carrying no prose: it neither extends a run nor starts one.
 */
export function isStructuralLine(cleaned: string, raw: string): boolean {
  return (
    cleaned === '' ||
    DIRECTIVE.test(raw) ||
    BLOCK_DELIMITER.test(cleaned) ||
    JSDOC_TAG.test(cleaned)
  )
}

export function findCommentSlop(source: string): CommentSlopFinding[] {
  const findings: CommentSlopFinding[] = []
  const comments = [...walkComments(source, { comments: true })]
  // A `//` block arrives as one token per line, so the run carries across
  // comments and only resets when a line of code breaks them apart.
  const state: RunState = { run: 0, runStart: '', runLine: 0, lastLine: -2 }
  // A shebang parses as a comment with its `#!` stripped, so counting it added
  // one to the run of every `//` line beneath it.
  const hasShebang = source.startsWith('#!')
  for (let ci = 0, count = comments.length; ci < count; ci += 1) {
    const comment = comments[ci]!
    if (hasShebang && comment.line === 1) {
      state.lastLine = 1
      continue
    }
    if (comment.line !== state.lastLine + 1) {
      state.run = 0
    }
    collectFromComment(comment.value, comment.line, findings, state)
  }
  return findings
}

interface RunState {
  run: number
  runStart: string
  runLine: number
  lastLine: number
}

function collectFromComment(
  value: string,
  startLine: number,
  findings: CommentSlopFinding[],
  state: RunState,
): void {
  const bodyLines = splitLines(value)
  for (let li = 0, { length } = bodyLines; li < length; li += 1) {
    const raw = bodyLines[li]!
    const cleaned = cleanCommentLine(raw)
    const lineNum = startLine + li
    state.lastLine = lineNum
    if (isStructuralLine(cleaned, raw)) {
      state.run = 0
      continue
    }
    if (BANNER.test(cleaned)) {
      findings.push({ kind: 'banner', line: lineNum, snippet: cleaned })
      state.run = 0
      continue
    }
    for (let ti = 0, tellCount = TELLS.length; ti < tellCount; ti += 1) {
      const tell = TELLS[ti]!
      if (tell.re.test(cleaned)) {
        findings.push({ kind: tell.kind, line: lineNum, snippet: cleaned })
      }
    }
    if (state.run === 0) {
      state.runStart = cleaned
      state.runLine = lineNum
    }
    state.run += 1
    if (state.run === MAX_COMMENT_RUN + 1) {
      findings.push({
        kind: 'essay',
        line: state.runLine,
        snippet: state.runStart,
      })
    }
  }
}

export function formatBlock(
  filePath: string,
  findings: readonly CommentSlopFinding[],
): string {
  const shown = findings
    .slice(0, 3)
    .map(f => `  ${f.kind} (line ${f.line}): ${f.snippet.slice(0, 60)}`)
    .join('\n')
  const more = findings.length > 3 ? `\n  …and ${findings.length - 3} more` : ''
  return (
    [
      verdictLine(
        'block',
        'no-comment-essays-guard',
        `this edit to ${filePath} adds ${findings.length} comment-slop finding(s).`,
      ),
      shown + more,
      `fix: cut each run to at most ${MAX_COMMENT_RUN} lines, starting at the line above - the rest belongs in the doc it links. See docs/vowen/agents.md/terse-comments.md.`,
    ].join('\n') + '\n'
  )
}

/**
 * Findings this edit introduces, keyed by kind and text so a line shift does
 * not read as new. Legacy slop is someone else's cleanup.
 */
function addedFindings(
  filePath: string,
  findings: readonly CommentSlopFinding[],
): CommentSlopFinding[] {
  let before = ''
  try {
    before = readFileSync(filePath, 'utf8')
  } catch {
    // No prior file: every finding is new.
    return [...findings]
  }
  const priorKeys = new Set(
    findCommentSlop(before).map(f => `${f.kind}\u0000${f.snippet}`),
  )
  return findings.filter(f => !priorKeys.has(`${f.kind}\u0000${f.snippet}`))
}

export const check = editGuard((filePath, content, payload) => {
  if (isTestFile(filePath) || !isSourceFile(filePath)) {
    return undefined
  }
  const source = materializePostEditContent(filePath, content, payload)
  if (!source) {
    return undefined
  }
  const findings = findCommentSlop(source)
  if (!findings.length) {
    return undefined
  }
  const added = addedFindings(filePath, findings)
  if (!added.length) {
    return undefined
  }
  return block(formatBlock(filePath, added))
})

export const hook = defineHook({
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'MultiEdit', 'Write'],
  type: 'guard',
})

/* c8 ignore start - entrypoint guard; exercised via subprocess */
void runHook(hook, import.meta.url)
/* c8 ignore stop */
