/*
 * @file In-source bypass markers carry a fixed grammar so a reviewer (and the
 *   machinery that reads them) can tell WHAT is being bypassed and WHY. Two
 *   forms live in vowen source:
 *
 *   - A per-site oxlint disable: `oxlint-disable-next-line <rule> -- <reason>`
 *     (or `oxlint-disable-line`). The vowen requires BOTH a rule id AND a
 *     `-- <reason>` — a bare `oxlint-disable-next-line`, no rule, silences every
 *     rule on the line, and a reasonless disable hides why the gate was waived.
 *     (File-scope `oxlint-disable` with no `-next-line`/`-line` is banned
 *     outright by `vowen/no-file-scope-oxlint-disable`; this rule covers the
 *     per-site forms it allows.)
 *   - A vowen plugin opt-out: `oxlint-disable-next-line <rule>` — needs a kebab `<id>`
 *     naming the rule's opt-out token. `oxlint-disable-next-line` with no token
 *     silently fails to match the rule's bypass checker, so the rule still
 *     fires and the author is confused.
 *
 *   Placement: a `oxlint-disable-next-line` marker belongs on its OWN line directly
 *   above the code it excuses — every enforcement surface (this plugin's
 *   leading-comment walk, the Claude guards, the git-hook scanners) honors that
 *   form, and it reads as a heading instead of trailing off the right edge. A
 *   trailing marker is flagged with an autofix that hoists it; trailing stays
 *   legal only when the line above already carries another marker (two waivers
 *   for one line need both slots).
 *
 *   The grammar findings are report-only (the missing rule/reason/id is the
 *   author's to supply); the placement finding is fixable. Default `error`.
 *   This is the only enforcement surface for the marker grammar — oxlint
 *   consumes its own disable directives but never checks that they carry a
 *   reason. Bypass: `oxlint-disable-next-line vowen/no-malformed-bypass-marker`.
 */

import {
  makeBypassCommentChecker,
  MAX_LEADING_COMMENT_LINES,
  sourceTextOf,
} from '../../lib/comment/markers.mts'
import type {
  AstComment,
  AstNode,
  RuleContext,
  RuleFix,
  RuleFixer,
} from '../../lib/rule/types.mts'

// A per-site oxlint disable directive — the comment body starts with one of
// these (anchored, so a prose mention of the directive is NOT a directive).
const PERSITE_DISABLE_RE = /^oxlint-disable-(?:line|next-line)\b/

// The canonical shape: directive, at least one rule token, ` -- `, a reason.
const WELL_FORMED_DISABLE_RE =
  /^oxlint-disable-(?:line|next-line)\s+\S.*?\s--\s+\S/

// This rule's own opt-out id — the plugin-owned checker builds the regex.
const ALLOW_ID = 'malformed-bypass-marker'

// A line that is entirely a comment, so the bypass checker keeps walking past
// it. Mirrors the walk in comment-markers.mts.
const COMMENT_ONLY_RE = /^\s*(?:\*|\/\*|\/\/)/

/**
 * Lines between a marker comment and the first code line below it. `0` means
 * the marker shares a line with code (a trailing marker, always in range).
 * `Infinity` means there is no code below it at all — nothing to exempt.
 */
export function markerDistanceToCode(
  sourceLines: readonly string[],
  comment: AstComment,
): number {
  const startLine = comment?.loc?.start?.line
  if (typeof startLine !== 'number' || startLine < 1) {
    return 0
  }
  const ownIdx = startLine - 1
  const own = sourceLines[ownIdx] ?? ''
  // Code precedes the marker on its own line → trailing marker, distance 0.
  if (own.trim() !== '' && !COMMENT_ONLY_RE.test(own)) {
    return 0
  }
  for (let idx = ownIdx + 1; idx < sourceLines.length; idx += 1) {
    const text = sourceLines[idx] ?? ''
    if (text.trim() === '' || COMMENT_ONLY_RE.test(text)) {
      continue
    }
    return idx - ownIdx
  }
  return Number.POSITIVE_INFINITY
}

/**
 * The hoist fix for a trailing marker: one contiguous range replacement that
 * rewrites `<indent><code> // oxlint-disable-next-line <rule>` into the marker
 * line (same indent) followed by the code line, trailing spaces trimmed.
 * Returns undefined when the comment's offsets are unavailable — no fix beats a
 * corrupting one.
 */
function hoistTrailingMarkerFix(
  sourceText: string,
  comment: AstComment,
): ((fixer: RuleFixer) => RuleFix) | undefined {
  const cs = comment.range?.[0] ?? comment.start
  const ce = comment.range?.[1] ?? comment.end
  const startLine = comment.loc?.start?.line
  if (
    typeof cs !== 'number' ||
    typeof ce !== 'number' ||
    typeof startLine !== 'number' ||
    startLine < 1
  ) {
    return undefined
  }
  const lineStart = sourceText.lastIndexOf('\n', cs - 1) + 1
  const before = sourceText.slice(lineStart, cs)
  // Only hoist when real code precedes the marker on this line — a marker
  // already alone on its line has nothing to hoist.
  if (before.trim() === '') {
    return undefined
  }
  const indent = /^\s*/.exec(before)?.[0] ?? ''
  // Copied verbatim: only a trailing `-disable-next-line` reaches here, and
  // above the code that spelling already targets the line it means to waive.
  const commentText = sourceText.slice(cs, ce)
  const codePart = before.replace(/\s+$/, '')
  return (fixer: RuleFixer) =>
    fixer.replaceTextRange(
      [lineStart, ce],
      `${indent}${commentText}\n${codePart}`,
    )
}

/**
 * The finding one marker comment earns: the message to report and, when the
 * finding is the fixable placement one, the hoist fix that goes with it.
 */
interface MarkerVerdict {
  messageId: string
  fixFn?: ((fixer: RuleFixer) => RuleFix) | undefined
}

/**
 * True when `body` — the comment's trimmed text — is a live per-site oxlint
 * disable directive. A JSDoc block is prose ABOUT the marker shape (this file's
 * own header quotes it), never a directive, so it never matches.
 */
function isMarkerDirectiveComment(comment: AstComment, body: string): boolean {
  if (comment.type === 'Block' && body.startsWith('*')) {
    return false
  }
  return PERSITE_DISABLE_RE.test(body)
}

// Matches a per-site disable directive that already names at least one rule
// token, so only its `-- <reason>` tail is missing.
const DISABLE_WITH_RULE_RE = /^oxlint-disable-(?:line|next-line)\s+\S/

// Directives (lint, TypeScript, formatter, coverage, triple-slash) that carry
// semantic tooling instructions and must never be folded into another comment.
const TOOLING_DIRECTIVE_RE =
  /^(?:(?:oxlint|eslint)-disable|@ts-|c8\s+ignore|v8\s+ignore|istanbul\s+ignore|oxfmt-ignore|prettier-ignore|biome-ignore|\/)/i

/**
 * Deterministically fold an immediately preceding plain `// <explanation>`
 * comment line into `-- <reason>` on a reasonless line-comment disable marker.
 * Returns undefined when there is no immediately preceding explanation comment,
 * when the marker has no rule token, when the preceding line is a tooling
 * directive or decorative divider, or when offsets are unavailable.
 */
function foldPrecedingReasonFix(
  sourceText: string,
  sourceLines: readonly string[],
  comment: AstComment,
  body: string,
): ((fixer: RuleFixer) => RuleFix) | undefined {
  if (comment.type !== 'Line' || !DISABLE_WITH_RULE_RE.test(body)) {
    return undefined
  }
  const cs = comment.range?.[0] ?? comment.start
  const ce = comment.range?.[1] ?? comment.end
  const startLine = comment.loc?.start?.line
  if (
    typeof cs !== 'number' ||
    typeof ce !== 'number' ||
    typeof startLine !== 'number' ||
    startLine < 2
  ) {
    return undefined
  }
  const ownLineStart = sourceText.lastIndexOf('\n', cs - 1) + 1
  const beforeOnOwnLine = sourceText.slice(ownLineStart, cs)
  // Only fold when the disable directive sits on its own line.
  if (beforeOnOwnLine.trim() !== '') {
    return undefined
  }
  const prevLine = sourceLines[startLine - 2] ?? ''
  const prevMatch = /^\s*\/\/\s*(.+?)\s*$/.exec(prevLine)
  if (!prevMatch) {
    return undefined
  }
  const explanation = prevMatch[1]!
  // Never fold another tooling directive or a decorative non-prose divider.
  if (TOOLING_DIRECTIVE_RE.test(explanation) || !/[A-Za-z0-9]/.test(explanation)) {
    return undefined
  }
  const prevLineStart =
    ownLineStart > 0 ? sourceText.lastIndexOf('\n', ownLineStart - 2) + 1 : 0
  const indent = /^\s*/.exec(beforeOnOwnLine)?.[0] ?? ''
  const cleanBody = body.replace(/\s+--\s*$/, '').trimEnd()
  return (fixer: RuleFixer) =>
    fixer.replaceTextRange(
      [prevLineStart, ce],
      `${indent}// ${cleanBody} -- ${explanation}`,
    )
}

/**
 * The verdict for one directive comment, `undefined` when it is well formed and
 * correctly placed. Two findings are possible: the grammar is incomplete —
 * missing a rule id or a reason — or a `-next-line` marker trails its code,
 * where the marker points at the line BELOW and so waives nothing.
 */
function markerGrammarVerdict(
  comment: AstComment,
  body: string,
  sourceText: string,
  sourceLines: readonly string[],
): MarkerVerdict | undefined {
  if (!WELL_FORMED_DISABLE_RE.test(body)) {
    return {
      fixFn: foldPrecedingReasonFix(sourceText, sourceLines, comment, body),
      messageId: 'missingDisableReason',
    }
  }
  if (
    sourceText.trim() !== '' &&
    comment.type === 'Line' &&
    /^oxlint-disable-next-line\b/.test(body) &&
    markerDistanceToCode(sourceLines, comment) === 0
  ) {
    return {
      messageId: 'preferMarkerAbove',
      fixFn: hoistTrailingMarkerFix(sourceText, comment),
    }
  }
  return undefined
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'In-source bypass markers must match the canonical grammar — `oxlint-disable-next-line <rule> -- <reason>` — so a reviewer can see what is waived and why, and sit on their own line above the code they excuse.',
      category: 'Possible Errors',
      recommended: true,
    },
    fixable: 'code',
    messages: {
      missingDisableReason:
        'Malformed oxlint-disable `{{body}}`; use `oxlint-disable-next-line <rule> -- <reason>`.',
      preferMarkerAbove:
        'Trailing bypass marker `{{body}}`; put the marker on its own line ABOVE the code.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    const hasBypassComment = makeBypassCommentChecker(context, ALLOW_ID)
    const sourceCode = context.getSourceCode
      ? context.getSourceCode()
      : context.sourceCode
    return {
      Program(_node: AstNode<'Program'>) {
        const sourceText = sourceTextOf(context)
        const sourceLines = sourceText.split('\n')
        const comments =
          (sourceCode.getAllComments && sourceCode.getAllComments()) || []
        for (let i = 0, { length } = comments; i < length; i += 1) {
          const c = comments[i]!
          const body = (c.value || '').trim()
          if (!isMarkerDirectiveComment(c, body)) {
            continue
          }
          const verdict = markerGrammarVerdict(c, body, sourceText, sourceLines)
          if (!verdict) {
            continue
          }
          if (hasBypassComment(c)) {
            continue
          }
          context.report({
            node: c,
            messageId: verdict.messageId,
            data: {
              body,
              limit: String(MAX_LEADING_COMMENT_LINES),
            },
            ...(verdict.fixFn ? { fix: verdict.fixFn } : {}),
          })
        }
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
