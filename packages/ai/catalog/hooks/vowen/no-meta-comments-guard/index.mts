#!/usr/bin/env node
// Claude Code PreToolUse hook — no-meta-comments-guard.
//
// Blocks Edit/Write tool calls that introduce a comment which:
//
//   (a) References the current task / user request rather
//       than the code's runtime semantics.
//
//   (b) Describes code that was removed rather than code that
//       exists.
//
// Per CLAUDE.md "Code style → Comments": comments default to none;
// when written, audience is a junior dev — explain the CONSTRAINT
// or the hidden invariant, not the development context (commit
// messages and PR descriptions are where development context goes).
//
// Reads a Claude Code PreToolUse JSON payload from stdin:
//   { "tool_name": "Edit"|"Write",
//     "tool_input": { "file_path": "...", "content"|"new_string": "..." } }
//
// Exit codes:
//   0 — pass (not Edit/Write, no meta comments).
//   2 — block, at least one meta-comment pattern found.
//
// Fails open on malformed payloads (exit 0 + stderr log).

import { walkComments } from '../_shared/ast/comments.mts'
import { splitLines } from '../_shared/ast/core.mts'
import { materializePostEditContent } from '../_shared/content/edit.mts'
import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'
import { verdictContinuation, verdictLine } from '../_shared/verdict.mts'

interface MetaCommentFinding {
  readonly kind: 'lone-member' | 'task' | 'removed-code'
  readonly line: number
  readonly snippet: string
  readonly suggestion: string
}

// Task / user-request references.
//
// Patterns are anchored on `// `, `/* `, `# `, ` * `, ` - ` (markdown
// bullet inside comment) so we don't false-positive on identifiers
// or string literals containing the words.
//
// Leading labels (`Task:`) are case-insensitive. The free-form phrases
// (`per the task`, `as requested`) match anywhere in the comment body.
const TASK_PATTERNS: ReadonlyArray<{
  readonly re: RegExp
  readonly stripPrefix?: RegExp | undefined
}> = [
  {
    // Newline or line-start, comment marker, then a task/plan label keyword + colon.
    re: /(^|\n)\s*(?:#|-|\*|\/\*|\/\/)\s*(?:note from (?:brief|plan|task)|plan|task)\s*:/i,
    stripPrefix:
      // Shape described above.
      // oxlint-disable-next-line vowen/require-regex-comment -- shape
      /^(\s*(?:#|-|\*|\/\*|\/\/)\s*)(?:note from (?:brief|plan|task)|plan|task)\s*:\s*/i,
  },
  {
    // Newline or line-start, comment marker, then "per the X" or "as requested" phrase.
    re: /(^|\n)\s*(?:#|-|\*|\/\*|\/\/)\s*(?:as requested|per the (?:brief|plan|request|spec|task|user)|per the user('s)? request)\b/i,
  },
  {
    // Newline or line-start, comment marker, then a FIXME/TODO/XXX + "from/per X" phrase.
    re: /(^|\n)\s*(?:#|-|\*|\/\*|\/\/)\s*(?:FIXME|TODO|XXX)\s+(?:from|per)\s+(?:the\s+)?(?:brief|plan|request|spec|task|user)\b/i,
  },
  {
    // Newline or line-start, comment marker, then a roadmap keyword + numeric/roman marker.
    re: /(^|\n)\s*(?:#|-|\*|\/\*|\/\/)\s*(?:iteration|milestone|phase|sprint|step|tier)\s+(?:[0-9]+[a-z]*|i{1,3}|iv|v|vi{0,3}|ix|x)\b/i,
    stripPrefix:
      // Shape described above.
      // oxlint-disable-next-line vowen/require-regex-comment -- shape
      /^(\s*(?:#|-|\*|\/\*|\/\/)\s*)(?:iteration|milestone|phase|sprint|step|tier)\s+(?:[0-9]+[a-z]*|i{1,3}|iv|v|vi{0,3}|ix|x)\s*[:.-]?\s*/i,
  },
]

// Phrases that justify keeping a thing for the sake of an older caller, matched
// ANYWHERE in a comment rather than only at its start. The vowen deletes instead
// of deprecating, so a comment arguing for a compatibility shim is describing
// either code that should be gone or a live contract mislabeled as debris; both
// mislead the next reader. These sit mid-sentence far more often than at a
// comment's head, which is the gap the line-start patterns above leave.
const BACK_COMPAT_PATTERNS: readonly RegExp[] = [
  // 'back-compat', 'back compat', 'backcompat'.
  /\bback[\s-]?compat(?:ibility)?\b/i,
  // 'backward compatibility', 'backwards-compatible', and the rest of the family.
  /\bbackwards?[\s-]?compat(?:ibility|ible)?\b/i,
  // 'for compatibility', the bare justification.
  /\bfor\s+compatibility\b/i,
  // 'legacy alias' / 'retired slot': a live name labelled as debris. `name` is
  // deliberately absent from the nouns, since a retired catalog name is a
  // domain object this repo reasons about in the present tense.
  /\b(?:legacy|retired)\s+(?:alias|env\s+var|slot)\b/i,
]

// Patterns that flag code-deletion phrases inside source comments.
const REMOVED_CODE_PATTERNS: readonly RegExp[] = [
  // Newline or line-start, comment marker, then the word 'removed' as a whole word.
  /(^|\n)\s*(?:#|\*|\/\*|\/\/)\s*removed\b/i,
  // Newline or line-start, comment marker, then the word 'previously' as a whole word.
  /(^|\n)\s*(?:#|\*|\/\*|\/\/)\s*previously\b/i,
  // Newline or line-start, comment marker, then the two-word phrase 'used to'.
  /(^|\n)\s*(?:#|\*|\/\*|\/\/)\s*used\s+to\b/i,
  // Newline or line-start, comment marker, then the two-word phrase 'no longer'.
  /(^|\n)\s*(?:#|\*|\/\*|\/\/)\s*no\s+longer\b/i,
  // Newline or line-start, comment marker, then the word 'formerly' as a whole word.
  /(^|\n)\s*(?:#|\*|\/\*|\/\/)\s*formerly\b/i,
  ...BACK_COMPAT_PATTERNS,
]

/**
 * Uppercase the first alphabetic character that follows the comment marker, so
 * a stripped label reads naturally. Skips the comment marker tokens so they
 * don't count as "first letter".
 */
export function uppercaseFirstLetterAfterMarker(line: string): string {
  const m = line.match(
    /^(?<prefix>\s*(?:#|-|\*|\/\*|\/\/)\s*)(?<firstChar>[a-zA-Z])/,
  )
  if (!m) {
    return line
  }
  const prefix = m.groups!['prefix']!
  const firstChar = m.groups!['firstChar']!
  return prefix + firstChar.toUpperCase() + line.slice(prefix.length + 1)
}

// Body-only versions of the patterns (no comment-marker prefix —
// the AST walker already gives us the body text).
const TASK_BODY_PATTERNS: ReadonlyArray<{
  readonly re: RegExp
  readonly stripBody?: RegExp | undefined
}> = [
  {
    // Body starts with "plan:", "task:", or "note from (brief|plan|task):" label.
    re: /^\s*(?:note from (?:brief|plan|task)|plan|task)\s*:/i,
    // Strips the leading label keyword + colon, leaving only the label's value text.
    stripBody: /^\s*(?:note from (?:brief|plan|task)|plan|task)\s*:\s*/i,
  },
  {
    // Body starts with "per the X" or "as requested" or "per the user('s) request".
    re: /^\s*(?:as requested|per the (?:brief|plan|request|spec|task|user)|per the user('s)? request)\b/i,
  },
  {
    // Body starts with a FIXME/TODO/XXX marker followed by "from/per (the) X".
    re: /^\s*(?:FIXME|TODO|XXX)\s+(?:from|per)\s+(?:the\s+)?(?:brief|plan|request|spec|task|user)\b/i,
  },
  {
    // Body starts with a roadmap keyword followed by a numeric or roman-numeral marker.
    re: /^\s*(?:iteration|milestone|phase|sprint|step|tier)\s+(?:[0-9]+[a-z]*|i{1,3}|iv|v|vi{0,3}|ix|x)\b/i,
    stripBody:
      // Shape described above.
      // oxlint-disable-next-line vowen/require-regex-comment -- shape
      /^\s*(?:iteration|milestone|phase|sprint|step|tier)\s+(?:[0-9]+[a-z]*|i{1,3}|iv|v|vi{0,3}|ix|x)\s*[:.-]?\s*/i,
  },
]

const REMOVED_CODE_BODY_PATTERNS: readonly RegExp[] = [
  /^\s*removed\b/i,
  /^\s*previously\b/i,
  /^\s*used\s+to\b/i,
  /^\s*no\s+longer\b/i,
  /^\s*formerly\b/i,
  ...BACK_COMPAT_PATTERNS,
]

// Historical narration, matched ANYWHERE in a comment rather than at its start.
// The start-anchored patterns above catch a comment that opens with the
// epitaph; narration usually arrives mid-sentence ("...and this call used to
// return a string"), which is the shape that reaches a reader.
//
// The set is deliberately narrow, because the obvious wider patterns measure
// badly against this tree and a guard that cries wolf gets bypassed:
//   - bare `used to <verb>` — half the hits are the passive-PURPOSE reading
//     ("Used to gate the dry-run bypass"), which is a live statement of what
//     something is for. Gating on a subject does not separate them either
//     ("the kind used to forge a chat-template").
//   - `historically` — reads as present-tense legacy state ("the manifest
//     historically holds BOTH forms"), not as the code's dead past.
//   - `in the past` — every hit compares a DATE ("a `removable:` date in the
//     past"), a live concept.
//   - `the old|previous <noun>` — mostly live domain objects ("splices the old
//     version straight back"). Only `implementation` is reliably an epitaph.
const HISTORICAL_NARRATION_PATTERNS: readonly RegExp[] = [
  // A temporal contrast: whatever follows is stated to be no longer true.
  /\bused\s+to\s+be\b/i,
  // A relative clause pinning a past behaviour to a named thing.
  /\b(?:that|which)\s+used\s+to\s+\w+/i,
  // First-person narration of a superseded approach.
  /\bwe\s+(?:once|previously|used\s+to)\s+\w+/i,
  // Past-tense passive: "was previously caught", "were previously copied".
  // `has|have previously been` is excluded — that shape reports live external
  // state ("has previously been published").
  /\b(?:was|were)\s+previously\s+\w+/i,
  // The superseded design, named as such.
  /\bthe\s+(?:former|old|previous|prior)\s+implementation\b/i,
  // Explicit references to the edit that is landing.
  /\bbefore\s+this\s+(?:change|commit|fix|patch|pr)\b/i,
  /\bat\s+one\s+point\b/i,
  // A TRANSIENT state, described as if it were the rationale. "the debt is not
  // yet enumerated", "members do not have one yet" — the sentence dates itself,
  // and once the gap closes the comment is wrong rather than merely stale. Say
  // what the code does and why the rule is shaped that way; a reader who needs
  // the current gap can measure it.
  /\b(?:are|do|does|has|have|is)\s+not\s+yet\b/i,
  /\bnot\s+yet\s+(?:enumerated|implemented|migrated|ported|supported|wired)\b/i,
  /\bfor\s+now\b/i,
  /\buntil\s+(?:somebody|someone|then|they|we)\b/i,
]

/**
 * Whether a comment body narrates the code's past.
 *
 * Whitespace is collapsed first, so a phrase broken across wrapped comment
 * lines still matches. Quoted and backticked spans are then dropped, because a
 * phrase in quotes is being DISCUSSED rather than asserted: the rules that
 * detect this narration have to name the phrases they look for, and a detector
 * that flagged its own pattern table could never be edited.
 */
export function findHistoricalNarration(body: string): string | undefined {
  const flat = body
    .replace(/\s+/g, ' ')
    // Backtick and double-quote spans only. A single quote is an APOSTROPHE far
    // more often than a delimiter in prose, and treating `doesn't` as an opener
    // consumes text up to the next apostrophe, which mis-pairs every real quote
    // after it and lets a quoted phrase through.
    .replace(/`[^`]*`|"[^"]*"/g, ' ')
  for (
    let i = 0, { length } = HISTORICAL_NARRATION_PATTERNS;
    i < length;
    i += 1
  ) {
    const match = HISTORICAL_NARRATION_PATTERNS[i]!.exec(flat)
    if (match) {
      return match[0]
    }
  }
  return undefined
}

const HISTORICAL_SUGGESTION =
  '(state what the code does NOW - its past belongs to git history, and a reader cannot act on it)'

/**
 * The task-narration finding one comment line carries, if any — a comment that
 * describes the edit being made rather than the code that stays.
 */
function taskCommentFinding(
  cleaned: string,
  commentKind: string,
  lineNum: number,
  sourceLine: string,
): MetaCommentFinding | undefined {
  for (const { re, stripBody } of TASK_BODY_PATTERNS) {
    if (!re.test(cleaned)) {
      continue
    }
    const stripped = stripBody
      ? cleaned.replace(stripBody, '').trim()
      : cleaned.trim()
    const suggestion = uppercaseFirstLetterAfterMarker(
      commentKind === 'Line' ? `// ${stripped}` : `* ${stripped}`,
    )
    return {
      kind: 'task',
      line: lineNum,
      snippet: sourceLine,
      /* c8 ignore next - suggestion is always a non-empty string; the || arm is unreachable */
      suggestion:
        suggestion ||
        '(remove the comment entirely - it has no runtime content)',
    }
  }
  return undefined
}

/**
 * The removed-code finding one comment line carries, if any — a comment that
 * narrates code no longer in the file.
 */
function removedCodeCommentFinding(
  cleaned: string,
  lineNum: number,
  sourceLine: string,
): MetaCommentFinding | undefined {
  for (let i = 0, { length } = REMOVED_CODE_BODY_PATTERNS; i < length; i += 1) {
    if (!REMOVED_CODE_BODY_PATTERNS[i]!.test(cleaned)) {
      continue
    }
    return {
      kind: 'removed-code',
      line: lineNum,
      snippet: sourceLine,
      suggestion:
        '(remove the comment - code that no longer exists is git-history territory, not source comments)',
    }
  }
  return undefined
}

/**
 * AST-based detector for JS/TS/JSX/TSX source. Uses `walkComments` from the
 * shared acorn helper to walk just the comment tokens — string-literal mentions
 * don't trigger.
 */
export function findMetaCommentsAst(text: string): MetaCommentFinding[] {
  const findings: MetaCommentFinding[] = []
  const lines = splitLines(text)
  const comments = [...walkComments(text, { comments: true })]
  // Lines that already produced a finding, so the block-level narration pass
  // does not report the same comment twice.
  const claimed = new Set<number>()
  for (let ci = 0, commentCount = comments.length; ci < commentCount; ci += 1) {
    const c = comments[ci]!
    const bodyLines = splitLines(c.value)
    let reported = false
    for (let li = 0; li < bodyLines.length; li += 1) {
      const body = bodyLines[li]!
      const cleaned = body.replace(/^\s*\*\s?/, '')
      const lineNum = c.line + li
      /* c8 ignore next - defensive fallback; comment lines are always within source bounds after a successful parse */
      const sourceLine = (lines[lineNum - 1] ?? '').trim()
      const task = taskCommentFinding(cleaned, c.kind, lineNum, sourceLine)
      if (task) {
        findings.push(task)
        continue
      }
      const removed = removedCodeCommentFinding(cleaned, lineNum, sourceLine)
      if (removed) {
        findings.push(removed)
        reported = true
        claimed.add(lineNum)
      }
    }
    if (reported) {
      claimed.add(c.line)
    }
  }
  for (const group of groupContiguousComments(comments)) {
    if (claimed.has(group.line)) {
      continue
    }
    const narration = findHistoricalNarration(group.body)
    if (narration) {
      findings.push({
        kind: 'removed-code',
        line: group.line,
        snippet: narration,
        suggestion: HISTORICAL_SUGGESTION,
      })
    }
  }
  return findings
}

/**
 * Group a run of adjacent `//` comments into one body, and leave every other
 * comment as its own group.
 *
 * A reader sees a run of line comments as ONE paragraph, and the parser reports
 * each line as a separate comment. Checking them individually splits any phrase
 * that wraps, which both misses narration spanning a line break and breaks
 * quote pairing: the opening quote of a quoted phrase sits on the previous
 * line, so the phrase reads as unquoted.
 */
function groupContiguousComments(
  comments: ReadonlyArray<{ kind: string; line: number; value: string }>,
): Array<{ body: string; line: number }> {
  const groups: Array<{ body: string; line: number }> = []
  let current: { body: string; line: number; lastLine: number } | undefined
  for (let i = 0, { length } = comments; i < length; i += 1) {
    const c = comments[i]!
    if (
      c.kind === 'Line' &&
      current !== undefined &&
      c.line === current.lastLine + 1
    ) {
      current.body += `\n${c.value}`
      current.lastLine = c.line
      continue
    }
    if (current !== undefined) {
      groups.push({ body: current.body, line: current.line })
    }
    current =
      c.kind === 'Line'
        ? { body: c.value, line: c.line, lastLine: c.line }
        : undefined
    if (current === undefined) {
      groups.push({ body: c.value, line: c.line })
    }
  }
  if (current !== undefined) {
    groups.push({ body: current.body, line: current.line })
  }
  return groups
}

/**
 * Lexical-regex fallback for non-JS sources (C++, Rust, Go, Python, shell). The
 * acorn-wasm parser only understands JS/TS, so for those languages we keep the
 * marker-anchored regex scan.
 */
export function findMetaCommentsLexical(text: string): MetaCommentFinding[] {
  const findings: MetaCommentFinding[] = []
  const lines = splitLines(text)

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    let reported = false
    for (const { re, stripPrefix } of TASK_PATTERNS) {
      if (!re.test(`\n${line}`)) {
        continue
      }
      const stripped = stripPrefix
        ? line.replace(stripPrefix, '$1').replace(/\s+/g, ' ').trim()
        : line
            .trim()
            .replace(/^[\s/*#-]+/, '')
            .trim()
      const suggestion = uppercaseFirstLetterAfterMarker(stripped)
      findings.push({
        kind: 'task',
        line: i + 1,
        snippet: line.trim(),
        /* c8 ignore next - suggestion is always a non-empty string; the || arm is unreachable */
        suggestion:
          suggestion ||
          '(remove the comment entirely — it has no runtime content)',
      })
      break
    }
    for (let j = 0, { length: len } = REMOVED_CODE_PATTERNS; j < len; j += 1) {
      const re = REMOVED_CODE_PATTERNS[j]!
      if (!re.test(`\n${line}`)) {
        continue
      }
      findings.push({
        kind: 'removed-code',
        line: i + 1,
        snippet: line.trim(),
        suggestion:
          '(remove the comment — code that no longer exists is git-history territory, not source comments)',
      })
      reported = true
      break
    }
    // Only on lines that are comments, since this pattern set is unanchored and
    // would otherwise match ordinary code and string literals.
    if (!reported && /^\s*(?:#|--|\*|\/\*|\/\/)/.test(line)) {
      const narration = findHistoricalNarration(line)
      if (narration) {
        findings.push({
          kind: 'removed-code',
          line: i + 1,
          snippet: narration,
          suggestion: HISTORICAL_SUGGESTION,
        })
      }
    }
  }
  return findings
}

const JS_TS_FILE_RE = /\.(?:[cm]?[jt]sx?)$/

// A member line inside an interface, object literal, type literal, or enum:
// `name: Type`, `name?: Type`, `readonly name: Type`, `name,`, `NAME = 1,`.
// Anchored on a leading indent so a top-level statement never matches.
const MEMBER_LINE_RE = /^\s+(?:readonly\s+)?[A-Za-z_$][\w$]*\??\s*[:=,]/

// A line that opens or closes a block, used to bound the sibling scan.
const BLOCK_EDGE_RE = /[{}]\s*$|^\s*[})\]]/

// The smallest sibling count worth reporting. A one- or two-member block is
// too small for a lone comment to read as an outlier.
const LONE_MEMBER_MIN_SIBLINGS = 3

/**
 * The contiguous same-indent member run around one commented member: how many
 * siblings it holds, and how many of those carry a comment of their own.
 */
function scanMemberSiblings(
  lines: readonly string[],
  commentIdx: number,
  memberIdx: number,
  indent: number,
): { commented: number; siblings: number } {
  const { length } = lines
  let siblings = 0
  let commented = 0
  for (const dir of [-1, 1]) {
    let cursor = dir === -1 ? commentIdx - 1 : memberIdx + 1
    while (cursor >= 0 && cursor < length) {
      const line = lines[cursor]!
      const bare = line.trim()
      if (bare === '') {
        cursor += dir
        continue
      }
      const lineIndent = line.length - line.trimStart().length
      if (bare.startsWith('//')) {
        // A comment in the run belongs to whichever member follows it.
        if (dir === 1) {
          commented += 1
        }
        cursor += dir
        continue
      }
      if (lineIndent !== indent || BLOCK_EDGE_RE.test(bare)) {
        break
      }
      if (!MEMBER_LINE_RE.test(line)) {
        break
      }
      siblings += 1
      if (
        dir === -1 &&
        cursor > 0 &&
        lines[cursor - 1]!.trim().startsWith('//')
      ) {
        commented += 1
      }
      cursor += dir
    }
  }
  return { commented, siblings }
}

/**
 * Comments sitting alone above one member of an otherwise bare member block.
 *
 * Comments default to none, so a single annotated member among uncommented
 * siblings reads as drive-by narration rather than a constraint the block
 * needed. Scans the contiguous run of same-indent member lines around the
 * commented one and reports only when every other member carries no comment.
 */
export function findLoneMemberComments(text: string): MetaCommentFinding[] {
  const findings: MetaCommentFinding[] = []
  const lines = splitLines(text)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const raw = lines[i]!
    const trimmed = raw.trim()
    if (!trimmed.startsWith('//')) {
      continue
    }
    // Walk past a multi-line `//` run to the first code line under it.
    let codeIdx = i
    while (codeIdx < length && lines[codeIdx]!.trim().startsWith('//')) {
      codeIdx += 1
    }
    const member = lines[codeIdx]
    if (member === undefined || !MEMBER_LINE_RE.test(member)) {
      continue
    }
    const indent = member.length - member.trimStart().length
    // Collect the contiguous sibling run at this indent, and note which of
    // them are preceded by a comment.
    const { commented, siblings } = scanMemberSiblings(
      lines,
      i,
      codeIdx,
      indent,
    )
    if (siblings + 1 >= LONE_MEMBER_MIN_SIBLINGS && commented === 0) {
      findings.push({
        kind: 'lone-member',
        line: i + 1,
        snippet: trimmed,
        suggestion:
          'no sibling member carries a comment - drop it, or explain the constraint where the type is used',
      })
    }
    i = codeIdx
  }
  return findings
}

export function findMetaComments(
  text: string,
  filePath: string,
  wholeFile?: string | undefined,
): MetaCommentFinding[] {
  if (!JS_TS_FILE_RE.test(filePath)) {
    return findMetaCommentsLexical(text)
  }
  // The lone-member scan reads the WHOLE file, the others only the added text.
  // Whether a commented member is alone depends on siblings the edit window
  // may not contain: an Edit hands a guard its `new_string` alone, so an edit
  // that rewrites one commented field of an interface whose other fields are
  // commented elsewhere looks like a lone comment and blocks wrongly.
  //
  // Findings are then narrowed back to comments this edit actually introduces,
  // so reading the whole file buys sibling context without turning every edit
  // into a report on comments already sitting in the file.
  const added = new Set(
    splitLines(text)
      .map(line => line.trim())
      .filter(line => line.startsWith('//')),
  )
  return [
    ...findMetaCommentsAst(text),
    ...findLoneMemberComments(wholeFile ?? text).filter(f =>
      added.has(f.snippet),
    ),
  ]
}

export const check = editGuard(
  (filePath, content, payload) => {
    // Only check source files. Markdown / json / yaml don't have
    // "code comments" in the relevant sense.
    if (!/\.(?:[cm]?[jt]sx?|cc|cpp|h|hpp|rs|go|py|sh)$/.test(filePath)) {
      return undefined
    }
    const text = content ?? ''
    if (!text) {
      return undefined
    }

    const findings = findMetaComments(
      text,
      filePath,
      materializePostEditContent(filePath, content, payload),
    )
    if (findings.length === 0) {
      return undefined
    }

    const lines: string[] = []
    for (let i = 0, { length } = findings; i < length; i += 1) {
      const f = findings[i]!
      const verb = f.kind === 'task' ? 'rewrite' : 'delete'
      const body = `${verb} line ${f.line} (${f.kind}) "${f.snippet}" - ${f.suggestion}`
      lines.push(
        i === 0
          ? verdictLine('block', 'no-meta-comments-guard', body)
          : verdictContinuation(body),
      )
    }
    return block(lines.join('\n') + '\n')
  },
  { vowenOnly: true },
)

export const hook = defineHook({
  bypass: ['lone-member-comment'],
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'Write', 'MultiEdit'],
  scope: 'convention',
  type: 'guard',
})

void runHook(hook, import.meta.url)
