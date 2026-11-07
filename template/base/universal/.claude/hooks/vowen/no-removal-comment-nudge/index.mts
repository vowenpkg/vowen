#!/usr/bin/env node
// Claude Code PreToolUse hook — no-removal-comment-nudge.
//
// @file Heuristic: a comment explaining where something went belongs at the ADD
//   site, not the removal site. A comment left where code was deleted is
//   orphaned noise — the reader has nothing to attach it to. Only the ADD site
//   has context a junior reader can act on ("X now lives in Y" is useful next
//   to the import/call/config that replaces it; it is useless next to a blank
//   line, which is all a removal site leaves behind).
//
// Detection (three modes, on Edit/MultiEdit):
//   - Relocation (removal-gated): old_string REMOVES ≥1 code line AND
//     new_string ADDS a comment carrying a relocation phrase — "moved to",
//     "now lives", "no longer here", "lives in", "handled elsewhere", etc.
//   - Temporal narration (ungated): new_string ADDS a comment narrating the
//     dead past — "used to be", "that/which replaced the", "replaced the
//     old/legacy", "formerly known as", "no longer used". Describe the present
//     state; the deprecated past is noise the reader never needs.
//   - Negation / disclaimer (ungated): new_string ADDS a comment that defines
//     the code by what it is NOT, lacks, or is not like — "not a fork", "not a
//     derivative", "inspired by X", "unlike X", "we don't include a Y".
//     Describe what the code IS; never comment on what it isn't or lacks. When
//     something is removed or absent, the code simply doesn't mention it.
//
//   Does NOT fire when:
//   - Only comments changed, no code removal.
//   - The added comment doesn't carry a relocation phrase.
//   - The comment was already present in old_string, not newly added.
//   - Write tool calls (no old/new distinction — Write replaces the whole
//     file, so there's no meaningful "removal site" context).
//
// Heuristic limitation:
//   The hook operates on the Edit fragment (old_string/new_string), not the
//   full file. A relocation phrase in a newly added comment strongly suggests
//   the author is annotating a removal site — but the hook can't guarantee
//   the comment will be orphaned after surrounding context is read. False
//   positives are possible (e.g. "# now lives in src/utils" added alongside
//   new code that replaces older code in the same fragment). The bar is
//   "obvious removal-site annotation", not "provably orphaned". When in doubt,
//   the hook stays silent (exits 0 without nudging).
//
// Bypass: no phrase — nudge never blocks, always exits 0.

import path from 'node:path'

import { defineHook, editGuard, notify, runHook } from '../_shared/guard.mts'
import { runGit } from '../_shared/git-runner.mts'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

// A line is a comment if it starts, after optional whitespace, with a
// comment marker. Covers: `//`, `#`, `*`, block-comment continuation,
// `/*`, `*/`. Does NOT cover inline comments (`code // comment`) — those
// are treated as code lines because the code portion is present.
const COMMENT_LINE_RE = /^\s*(?:\/\/|\/\*|\*\/|\*|#)\s*/

// A line is a code line when it is non-empty AND is not a comment line.
// Blank lines and comment-only lines are excluded.
function isCodeLine(line: string): boolean {
  const trimmed = line.trim()
  return trimmed.length > 0 && !COMMENT_LINE_RE.test(trimmed)
}

// A comment line is "newly added" when it appears in new_string but not in
// old_string. We compare by normalized text (strip the comment marker and
// trim) to avoid flagging a re-indented existing comment.
function commentText(line: string): string {
  return line.replace(COMMENT_LINE_RE, '').trim().toLowerCase()
}

// Relocation phrases that signal a removal-site comment. Kept narrow to
// minimize false positives — only phrases that clearly mean "the thing that
// WAS here is now somewhere else" qualify.
//
// Intentionally excluded:
//   - "see X" / "see above" / "see below" — these are pointer comments,
//     already handled by pointer-comment-nudge; they also appear legitimately
//     at non-removal sites.
//   - General "removed" / "formerly" — covered by no-meta-comments-guard.
//   - "TODO" / "FIXME" prefixes — separate concern.
const RELOCATION_RE =
  /\b(?:handled\s+(?:above|below|by|elsewhere|in)|lives?\s+in\b|managed\s+(?:above|below|by|here|in)|moved?\s+(?:above|below|from|here|into|to)|no\s+longer\s+(?:here|lives?|needed\s+here)|now\s+(?:lives?\s+(?:above|at|below|in)|managed\s+(?:above|below|here))|relocated\s+(?:above|below|from|to)|used?\s+to\s+(?:be|live)\s+(?:at|here|in))\b/i

// Temporal-deprecation NARRATION: a comment that describes the dead past
// instead of the present. Distinct from RELOCATION_RE — this fires anywhere
// no code-removal gate, because narrating a dead past is noise even far from a
// deletion. Kept to distinctive multi-word shapes so it doesn't
// false-positive on ordinary prose ("no longer than 80 chars", "the value
// replaced in the map"): a temporal contrast ("used to be"), a replacement
// narration ("that/which replaced the", "replaced the old/legacy/former"),
// a rename narration ("formerly known as"), or a hard "no longer used".
//
// The gate-epitaph shapes cover what a removal leaves behind when the author
// explains the thing they just deleted: "ran behind a FLAG gate", "until the X
// existed", "existed to dodge", "now that Y is gone". Bare "no longer exists"
// is deliberately absent — it reads 42 times in this tree as a live runtime
// condition ("a model that no longer exists"), not an epitaph, so matching it
// would flag mostly-correct comments.

// `used to <state verb>` is past-habitual narration. The verb list is stative
// on purpose, so the purposive sense ("used to parse the config") stays out.

// A removal verb naming its object is an epitaph: "lib-stable 7 retired the
// KEEL_PUBLIC_API_KEY export". The reader cannot act on it, and the code it
// describes is not there to read. Anchored on `<verb> the` and on the passive
// `was/has been <verb>`, so an ordinary present-tense use of the same word
// ("a retired worker", "dropped frames") does not match.
const REMOVAL_NARRATION = String.raw`(?:deleted|dropped|removed|retired)\s+the\b|(?:was|were|has\s+been|have\s+been)\s+(?:deleted|dropped|removed|retired)\b|no\s+longer\s+(?:available|exported|imported|provided|shipped)`

const TEMPORAL_NARRATION_RE = new RegExp(
  String.raw`\b(?:(?:lived|ran|sat)\s+behind\s+(?:a|an|the)\s+\S+|(?:that|which)\s+replaced\s+the|existed\s+to\s+(?:avoid|dodge|keep|work\s+around)|formerly\s+(?:called|known\s+as|named|the)|migrated\s+away\s+from|no\s+longer\s+(?:in\s+use|used)|now\s+that\s+[\w\s'-]{1,40}?\s+(?:are|is)\s+gone|replaced\s+the\s+(?:former|legacy|old|previous|prior)|until\s+the\s+[\w\s-]{1,30}?\s+existed|used\s+to\s+(?:be|carry|contain|exist|hold|live|point|read|say|sit|spell|stand)\b|` +
    REMOVAL_NARRATION +
    String.raw`)\b`,
  'i',
)

// Negation / DISCLAIMER: a comment that defines the code by what it is NOT,
// lacks, or is not like, instead of what it IS. Fires anywhere (no code-removal
// gate) — an identity/comparison disclaimer is noise regardless of context.
// Kept to distinctive derivation/comparison/lack shapes so ordinary behavioral
// negation ("does not mutate std::env", "not yet stable", "no unsafe") does NOT
// match: a derivation disclaimer ("not a fork", "not derived from"), an
// affiliation/inspiration disclaimer ("not affiliated", "inspired by"), a
// comparison ("unlike X", "as opposed to"), or an explicit feature-lack
// ("we don't include a Y", "no longer a Z").
const NEGATION_RE =
  /\b(?:(?:it|this|we)\s+(?:do(?:es)?\s+not|doesn'?t|don'?t)\s+(?:bundle|have|include|provide|ship|vendor)\s+(?:a|an|any)|as\s+opposed\s+to|in\s+contrast\s+to|inspired\s+by|no\s+affiliation\s+with|no\s+longer\s+(?:a|an)\b|not\s+(?:a|an)\s+(?:clone|copy|derivation|derivative|drop-in|fork|port|reimplementation|rewrite|variant)|not\s+(?:based|derived)\s+(?:on|off|from|of)|not\s+affiliated|not\s+like|rather\s+than\s+being|unlike)\b/i

/**
 * Result of inspecting an Edit's old/new fragments.
 */
export interface RemovalCommentFinding {
  readonly kind: 'negation' | 'relocation' | 'temporal'
  readonly phrase: string
  readonly commentSnippet: string
}

/**
 * Inspect old_string / new_string for the removal-site comment pattern.
 * Pure — no I/O. Returns a finding when the heuristic fires, else undefined.
 *
 * Algorithm:
 *
 * 1. Split both fragments into lines.
 * 2. Check old_string has at least one code line, non-comment, non-blank.
 * 3. Build a set of comment texts that exist in old_string (so we can skip
 *    comments that weren't newly added).
 * 4. For each comment line in new_string that is NOT already in old_string, check
 *    whether its text matches RELOCATION_RE.
 * 5. Fire on the first match.
 */
export function detectRemovalComment(
  oldStr: string,
  newStr: string,
): RemovalCommentFinding | undefined {
  if (!oldStr || !newStr || oldStr === newStr) {
    return undefined
  }

  const oldLines = oldStr.split(/\r?\n/)
  const newLines = newStr.split(/\r?\n/)

  // A removed code line gates the relocation mode (a relocation note is only
  // orphaned noise next to a deletion). Temporal narration is NOT gated — a
  // comment narrating the dead past is noise anywhere.
  const hasCodeRemoval = oldLines.some(isCodeLine)

  // Comment texts already present in old_string, so an existing (re-indented)
  // comment isn't treated as newly added.
  const existingCommentTexts = new Set<string>()
  for (let i = 0, { length } = oldLines; i < length; i += 1) {
    const line = oldLines[i]!
    if (COMMENT_LINE_RE.test(line.trimStart()) && line.trim().length > 0) {
      existingCommentTexts.add(commentText(line))
    }
  }

  // Scan new_string for newly added comments. Temporal narration fires first
  // (ungated); relocation fires only when code was removed.
  for (let i = 0, { length } = newLines; i < length; i += 1) {
    const line = newLines[i]!
    const trimmed = line.trim()
    if (!trimmed || !COMMENT_LINE_RE.test(trimmed)) {
      continue
    }
    const text = commentText(line)
    if (existingCommentTexts.has(text)) {
      continue
    }
    const temporal = TEMPORAL_NARRATION_RE.exec(text)
    if (temporal) {
      return {
        kind: 'temporal',
        phrase: temporal[0],
        commentSnippet: trimmed.slice(0, 80),
      }
    }
    const negation = NEGATION_RE.exec(text)
    if (negation) {
      return {
        kind: 'negation',
        phrase: negation[0],
        commentSnippet: trimmed.slice(0, 80),
      }
    }
    if (hasCodeRemoval) {
      const m = RELOCATION_RE.exec(text)
      if (m) {
        return {
          kind: 'relocation',
          phrase: m[0],
          commentSnippet: trimmed.slice(0, 80),
        }
      }
    }
  }
  return undefined
}

// A token distinctive enough that a repo-wide search for it is meaningful:
// UPPER_SNAKE with at least two segments, or camelCase with an internal hump.
// A short or single-word name (`id`, `text`, `value`) collides with unrelated
// code, so searching for it reports noise instead of the reference that stayed
// behind.
const DISTINCTIVE_IDENT_RE =
  /\b(?:[A-Z][A-Z\d]*(?:_[A-Z\d]+)+|[a-z][a-z\d]*(?:[A-Z][a-z\d]*)+)\b/g

// Cap the searches one edit can trigger. Each is a `git grep`, and an edit that
// drops a whole block would otherwise fan out to dozens.
const MAX_SEARCHED_IDENTS = 3

/**
 * Whether `text` DECLARES `ident` rather than merely using it: a binding
 * (`const NAME`, `function name`), or a property shape (`name:`, `name?:`).
 *
 * This is the difference between removing a thing and removing one call to it.
 * `const config = loadConfig()` → `// see config.ts` drops a call site while
 * `loadConfig` keeps living where it is declared, so every other file naming it
 * is correct and a search would report all of them.
 */
function declaresIdent(text: string, ident: string): boolean {
  const escaped = ident.replace(/[$()*+.?[\\\]^{|}]/g, '\\$&')
  return new RegExp(
    `\\b(?:class|const|enum|function|interface|let|type|var)\\s+${escaped}\\b|\\b${escaped}\\s*\\??\\s*:`,
  ).test(text)
}

/**
 * Identifiers `oldString` DECLARES and `newString` does not, filtered to the
 * distinctive shapes worth searching the tree for.
 *
 * This is the half a compiler and a comment regex both miss. A removed export
 * leaves type errors only where a type is involved: a test title, a fixture
 * string, or a comment naming the same identifier keeps compiling, and reads as
 * present-tense prose no phrase list matches.
 */
export function removedIdentifiers(
  oldString: string,
  newString: string,
): string[] {
  const before = new Set(oldString.match(DISTINCTIVE_IDENT_RE) ?? [])
  const after = new Set(newString.match(DISTINCTIVE_IDENT_RE) ?? [])
  const out: string[] = []
  for (const ident of before) {
    if (
      ident.length >= 6 &&
      !after.has(ident) &&
      declaresIdent(oldString, ident)
    ) {
      out.push(ident)
    }
  }
  // `out` is built here and never aliased, so an in-place sort is safe.
  out.sort()
  return out.slice(0, MAX_SEARCHED_IDENTS)
}

/**
 * Same as detectRemovalComment but handles MultiEdit's array of
 * { old_string, new_string } edits. Returns the first finding.
 */
export function detectRemovalCommentInEdits(
  edits: ReadonlyArray<{ old_string: string; new_string: string }>,
): RemovalCommentFinding | undefined {
  for (let i = 0, { length } = edits; i < length; i += 1) {
    const edit = edits[i]!
    const finding = detectRemovalComment(edit.old_string, edit.new_string)
    if (finding) {
      return finding
    }
  }
  return undefined
}

/**
 * A path in the form `git grep --name-only` emits: forward slashes, no `./`
 * prefix.
 */

function repoRelativeEditedPath(
  editedPath: string,
  run: (args: readonly string[]) => { status: number | null; stdout: string },
): string {
  if (!path.isAbsolute(editedPath)) {
    return editedPath
  }
  const root = run(['rev-parse', '--show-toplevel'])
  if (root.status !== 0) {
    return editedPath
  }
  const rel = path.relative(root.stdout.trim(), normalizePath(editedPath))
  return rel.startsWith('..') ? editedPath : rel
}
function toGrepPath(value: string): string {
  return normalizePath(value).replace(/^\.\//, '')
}

/**
 * Files still naming `ident`, excluding the one being edited. Tracked files
 * only — `git grep` skips ignored and generated trees for free, which is what
 * keeps this cheap enough to run on an edit.
 *
 * `editedPath` is compared as a repo-relative path. An absolute one never
 * matches a `git grep` line, so the edited file stays in its own result list —
 * noisy, never wrong.
 */
export function filesStillNaming(
  ident: string,
  editedPath: string,
  run: (args: readonly string[]) => {
    status: number | null
    stdout: string
  } = args => runGit(args),
): string[] {
  const result = run(['grep', '--name-only', '--fixed-strings', '-I', ident])
  // status 1 is `git grep`'s "no match", the common and healthy outcome.
  if (result.status !== 0) {
    return []
  }
  // EXACT equality on the repo-relative path, never a suffix test. In this repo
  // the cascade mirror `scripts/vowen/x.mts` is a string suffix of its template
  // source `template/base/universal/scripts/vowen/x.mts`, so a suffix test drops both the
  // edited file and its counterpart and reports a clean tree over two hits.
  // readFilePath anchors a relative tool path at the project root, so the
  // edit target can arrive absolute while `git grep` emits repo-relative
  // lines. Compare like with like: relativize an absolute edit target
  // against the git toplevel, and keep a path outside the repo absolute
  // (never matches - noisy, never wrong).
  const edited = toGrepPath(repoRelativeEditedPath(editedPath, run))
  return result.stdout
    .split(/\r?\n/)
    .map(line => toGrepPath(line.trim()))
    .filter(line => line.length > 0 && line !== edited)
}

function buildDanglingMessage(ident: string, files: readonly string[]): string {
  const shown = files.slice(0, 5)
  const rest = files.length - shown.length
  return [
    `[no-removal-comment-nudge] \`${ident}\` is gone from this edit, and ${files.length} other file(s) still name it.`,
    '',
    ...shown.map(f => `  ${f}`),
    ...(rest > 0 ? [`  …and ${rest} more`] : []),
    '',
    '  A removed identifier survives in places the compiler cannot see: a test',
    '  title, a fixture string, a comment. Those keep building and read as',
    '  present-tense prose, so no type error and no phrase list catches them.',
    '  Finish the removal, or leave the reference pointing at something real.',
    '',
    '  Reminder-only; not a block.',
  ].join('\n')
}

function buildMessage(finding: RemovalCommentFinding): string {
  if (finding.kind === 'negation') {
    return [
      '[no-removal-comment-nudge] Comment defines the code by what it is NOT or lacks.',
      '',
      `  Comment: ${finding.commentSnippet}`,
      `  Phrase:  "${finding.phrase}"`,
      '',
      '  Describe what the code IS, on its own terms. Never comment on what it is',
      '  not, what it lacks, or what it is not like — no "not a fork", "inspired by',
      '  X", "unlike Y", "no Z here". State the present identity; drop the negation.',
      '',
      '  Reminder-only; not a block.',
    ].join('\n')
  }
  if (finding.kind === 'temporal') {
    return [
      '[no-removal-comment-nudge] Comment narrates the past instead of the present.',
      '',
      `  Comment: ${finding.commentSnippet}`,
      `  Phrase:  "${finding.phrase}"`,
      '',
      '  Describe the current state — never what it "used to be" or "replaced".',
      '  The deprecated past is noise: the reader only needs the present truth.',
      '  Rewrite the comment to describe what the code does now, dropping the',
      '  reference to the removed/old thing (git log carries the history).',
      '',
      '  Reminder-only; not a block.',
    ].join('\n')
  }
  return [
    '[no-removal-comment-nudge] Relocation comment at a removal site.',
    '',
    `  Comment: ${finding.commentSnippet}`,
    `  Phrase:  "${finding.phrase}"`,
    '',
    '  A comment explaining where something moved belongs at the ADD site,',
    '  not where the code was removed. The reader at the removal site has',
    '  nothing to attach the comment to — it becomes orphaned noise.',
    '',
    '  Move the comment to wherever the replacement code/config lives,',
    '  or drop it entirely (git log carries the history).',
    '',
    '  Reminder-only; not a block.',
  ].join('\n')
}

/**
 * The MultiEdit `edits` entries that carry both string sides, from a payload
 * field typed as unknown. Anything else in the array is dropped: a malformed
 * entry has no old/new pair to compare.
 */
export function typedEditPairs(
  edits: unknown,
): Array<{ old_string: string; new_string: string }> {
  const typed: Array<{ old_string: string; new_string: string }> = []
  if (!Array.isArray(edits)) {
    return typed
  }
  for (const e of edits) {
    if (
      e !== null &&
      typeof e === 'object' &&
      typeof (e as { old_string?: unknown | undefined }).old_string ===
        'string' &&
      typeof (e as { new_string?: unknown | undefined }).new_string === 'string'
    ) {
      typed.push(e as { old_string: string; new_string: string })
    }
  }
  return typed
}

/**
 * The nudge text for the first identifier this edit dropped that the rest of
 * the tree still names, or undefined when nothing dangles.
 */
export function danglingIdentifierNotice(
  filePath: string,
  oldStr: string,
  newStr: string,
): string | undefined {
  const candidates = removedIdentifiers(oldStr, newStr)
  for (let i = 0, { length } = candidates; i < length; i += 1) {
    const ident = candidates[i]!
    const files = filesStillNaming(ident, filePath)
    if (files.length > 0) {
      return buildDanglingMessage(ident, files)
    }
  }
  return undefined
}

export const check = editGuard((filePath, _content, payload) => {
  // Only fires on Edit/MultiEdit — Write has no old/new distinction.
  const tool = payload.tool_name
  if (tool !== 'Edit' && tool !== 'MultiEdit') {
    return undefined
  }

  const input = payload.tool_input
  /* c8 ignore start - editGuard guarantees tool_input exists (file_path was resolved); unreachable in-process */
  if (!input) {
    return undefined
  }
  /* c8 ignore stop */

  // MultiEdit stops at the comment finding. Its later edits routinely
  // reintroduce what an earlier one dropped, so the per-edit dangling view
  // would report a removal the call as a whole never made.
  if (tool === 'MultiEdit') {
    const multiFinding = detectRemovalCommentInEdits(
      typedEditPairs(input.edits),
    )
    return multiFinding ? notify(buildMessage(multiFinding)) : undefined
  }

  const oldStr = input.old_string
  const newStr = input.new_string
  if (typeof oldStr !== 'string' || typeof newStr !== 'string') {
    return undefined
  }
  const finding = detectRemovalComment(oldStr, newStr)
  if (finding) {
    return notify(buildMessage(finding))
  }

  // No comment finding: check whether the edit dropped an identifier the rest
  // of the tree still names.
  const dangling = danglingIdentifierNotice(filePath, oldStr, newStr)
  return dangling ? notify(dangling) : undefined
})

export const hook = defineHook({
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'MultiEdit'],
  scope: 'convention',
  type: 'nudge',
})
void runHook(hook, import.meta.url)
