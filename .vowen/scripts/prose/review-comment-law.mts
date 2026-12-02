// Review-shape heuristics are advisory. File conventions and diff context need
// review; sentence and literal scans cannot establish compliance alone.

import { MAX_INLINE_PROSE_WORDS } from './profiles.mts'
import { countProseWords } from './util.mts'

export type ReviewCommentRuleId =
  | 'absorb-adjacent-comment'
  | 'anchor-is-computed'
  | 'brief-summary-intro'
  | 'clean-bill-of-health'
  | 'match-comment-density'
  | 'name-the-constant'
  | 'name-the-file'
  | 'no-foreign-convention'
  | 'prefer-native-suggestion'
  | 'suggestion-replaces-range'
  | 'terse-prose'
  | 'unanchorable-goes-in-body'

/**
 * One clause of the law, as data.
 */
export interface ReviewCommentLawEntry {
  id: ReviewCommentRuleId
  rule: string
}

/**
 * One advisory finding against one inline comment.
 */
export interface ReviewCommentSmell {
  /**
   * What to do about it, in one sentence.
   */
  detail: string
  rule: ReviewCommentRuleId
  /**
   * The offending fragment, trimmed to something quotable.
   */
  where: string
}

/**
 * Sentences of prose before the suggestion. A loose secondary cap, because
 * sentence count is a poor proxy for length: three short sentences read tighter
 * than two long ones, and the calibration set topped out at four. An early
 * draft of this module capped it at two and flagged thirteen of those sixteen.
 */
export const MAX_INLINE_PROSE_SENTENCES = 4

/**
 * How far a suggestion's comment density may sit from its target file's,
 * in percentage points, before it reads as foreign to that file.
 */
export const DENSITY_TOLERANCE_POINTS = 10

/**
 * Digit runs that are never worth naming: an index, a bare pair, a year-like
 * token in a URL. Two digits is where a literal starts carrying meaning.
 */
export const MIN_NAMEABLE_LITERAL_DIGITS = 2

/**
 * Phrases that read as a clean-bill-of-health verdict — the exact shape of
 * the owner-reported incident this module's two newest rules exist to fix:
 * an essay-length comment praising a PR that had nothing to flag. Matched
 * case-insensitively as a substring against the WHOLE comment, since praise
 * can open or close it. A first-cut list, same posture as the word/sentence
 * caps above — tune it, don't reinvent it, when a new praise phrasing shows
 * up in the wild.
 */
export const CLEAN_BILL_PHRASES: readonly string[] = [
  'approve on the merits',
  'looks good',
  'no code issues',
  'no findings',
  'no issues',
  'nothing to flag',
]

/**
 * A top-level review-comment intro past this many visible characters, or
 * carrying 3+ sentences (i.e. more than `MAX_SUMMARY_INTRO_SENTENCES`), reads
 * as a wall of text against `pr-review-comments.md`'s "one-line intro"
 * skeleton. Looser than a literal one line on purpose — a hard one-sentence
 * cap reads as a false positive on an intro that legitimately needs two
 * clauses to state the result, and a nudge/guard that cries wolf on ordinary
 * prose is one people learn to route around.
 */
export const MAX_SUMMARY_INTRO_CHARS = 500
export const MAX_SUMMARY_INTRO_SENTENCES = 2

/**
 * The character cap tightens to this when the comment is a clean-bill-of-
 * health verdict — a clean PR earns a sentence or two, not a report. The
 * sentence cap does NOT tighten further: `MAX_SUMMARY_INTRO_SENTENCES` is
 * already the universal ceiling, so there is nothing left to tighten there.
 */
export const CLEAN_BILL_INTRO_CHARS = 250

/**
 * The inline word/sentence budgets tighten to these when the comment is a
 * clean-bill-of-health verdict, mirroring `CLEAN_BILL_INTRO_CHARS` for the
 * inline-comment surface. Half of `MAX_INLINE_PROSE_WORDS` and tighter than
 * `MAX_INLINE_PROSE_SENTENCES` — a first-cut ratio, not a calibrated one; tune
 * alongside `CLEAN_BILL_PHRASES` as real clean-bill comments show up.
 */
export const CLEAN_BILL_INLINE_MAX_WORDS = 30
export const CLEAN_BILL_INLINE_MAX_SENTENCES = 2

/**
 * The eleven clauses, in the order a comment is written (not sorted, the
 * order is the lesson): anchor it, shape the suggestion, then write the
 * prose — followed by the two newer rules governing the surface a comment
 * sits inside (the top-level intro, and any comment's clean-bill-of-health
 * cap), which apply regardless of where in that sequence they are read.
 */
export const REVIEW_COMMENT_LAW: readonly ReviewCommentLawEntry[] =
  Object.freeze([
    Object.freeze({
      id: 'anchor-is-computed' as ReviewCommentRuleId,
      rule: 'Compute the new-file line from the diff hunks. An estimated anchor either fails the API or lands on unrelated code.',
    }),
    Object.freeze({
      id: 'prefer-native-suggestion' as ReviewCommentRuleId,
      rule: 'On GitHub, a fix expressible as a line-range replacement ships as a native ```suggestion block inside the line-level PR review comment anchored to that exact diff range. Do not put it in the top-level review body or a general issue comment. Use the exact `suggestion` fence, without a language label or diff markers, and include only the replacement text. This OVERRIDES the `Suggestion 💡:` label, which is for surfaces that have no commit-a-patch affordance. Reach for the label only when the fix spans files, needs judgement, or the surface cannot render a suggestion.',
    }),
    Object.freeze({
      id: 'suggestion-replaces-range' as ReviewCommentRuleId,
      rule: 'A ```suggestion block replaces exactly the lines covered by the inline comment anchor. For a multi-line replacement, set the review comment start and end lines to the full range; never include unanchored context or unified-diff markers, because the patch will not apply.',
    }),
    Object.freeze({
      id: 'absorb-adjacent-comment' as ReviewCommentRuleId,
      rule: 'When the anchored code sits under an explanatory comment, extend the anchor upward and rewrite that comment. Never stack a second comment on one statement, and never leave a sentence the fix made false.',
    }),
    Object.freeze({
      id: 'match-comment-density' as ReviewCommentRuleId,
      rule: "Measure the target file's comment-line percentage and match it. Comment frequency is a per-file property, so a heavy doc block is wrong in a terse file and a bare guard is wrong in a commented one.",
    }),
    Object.freeze({
      id: 'name-the-constant' as ReviewCommentRuleId,
      rule: "Suggested code names its constants. A bare literal is exempt only at that constant's definition site, or where the file's own convention is already literal.",
    }),
    Object.freeze({
      id: 'terse-prose' as ReviewCommentRuleId,
      rule: `Keep the prose above the suggestion within ${MAX_INLINE_PROSE_WORDS} words, a few short sentences. The block carries the detail; prose that restates it doubles the reading.`,
    }),
    Object.freeze({
      id: 'name-the-file' as ReviewCommentRuleId,
      rule: 'Name the file, not its role. "the runbook" makes a reader ask which document; a path does not.',
    }),
    Object.freeze({
      id: 'unanchorable-goes-in-body' as ReviewCommentRuleId,
      rule: 'A finding in a file the diff does not touch goes in the review body, with one clause saying why it is not inline. Never invent a nearby anchor.',
    }),
    Object.freeze({
      id: 'no-foreign-convention' as ReviewCommentRuleId,
      rule: 'Check that the target repo enforces a convention before citing it. Vowen doctrine does not apply outside the vowen; when no guard exists, mark the note as a preference and say so.',
    }),
    Object.freeze({
      id: 'brief-summary-intro' as ReviewCommentRuleId,
      rule: `A review's intro states the outcome within ${MAX_SUMMARY_INTRO_SENTENCES} sentences and ${MAX_SUMMARY_INTRO_CHARS} characters. Keep findings and impact visible under headings. Fold only supplemental evidence.`,
    }),
    Object.freeze({
      id: 'clean-bill-of-health' as ReviewCommentRuleId,
      rule: `A comment reporting no issues ("looks good", "no findings", …) earns a sentence or two, never a report. Its cap is tighter than an ordinary finding's: ${CLEAN_BILL_INTRO_CHARS} characters for a top-level intro, ${CLEAN_BILL_INLINE_MAX_WORDS} words for an inline comment.`,
    }),
  ])

/**
 * The law as a verbatim prompt block, for any agent prompt that may post an
 * inline review comment. Paraphrase is how a rule decays into a suggestion.
 */
export const REVIEW_COMMENT_LAW_PROMPT = [
  'Review-comment law, inline AND top-level (verbatim, non-negotiable):',
  ...REVIEW_COMMENT_LAW.map(entry => `- ${entry.rule}`),
].join('\n')

// A fenced suggestion block, capturing its contents. Tolerates the four-tick
// fence a block containing three-tick code needs.
const SUGGESTION_RE = /^\s{0,3}(`{3,})suggestion\s*$([\s\S]*?)^\s{0,3}\1\s*$/gm
// Any fenced code block, stripped before sentence-counting so a period inside
// sample code never reads as a sentence end. A top-level review intro may
// legitimately carry a VISIBLE ```suggestion block before its first
// <details> - burying it there would make it un-clickable - so this module
// strips fences rather than assuming leadProse already excluded them (that
// assumption holds for an INLINE comment, whose lead prose stops at the
// first fence by construction, but not for a summary intro, which stops at
// <details> instead and may still contain one).
const FENCED_CODE_BLOCK_RE = /```[\s\S]*?```/g
// A markdown table row, checked on already-fence-stripped text so a
// table-shaped code sample is never mistaken for a live table.
const MARKDOWN_TABLE_ROW_RE = /^\s*\|.+\|\s*$/m
// The tag that opens a `<details>` fold. Matched case-insensitively, same as
// pr-body-law.mts's own DETAILS_RE, so a fold written `<Details>` still
// counts.
const DETAILS_TAG_RE = /<details\b/i
// A role word standing in for a document. Matched with a leading article so
// "the runbook" is a hit and "runbook.md" is not.
const ROLE_WORD_RE =
  /\b(?:that|the|this)\s+(?:runbook|doc|document|spec|guide|playbook|writeup)\b/gi
// The vowen's prose remediation label. Two spellings reach this: `fix idea`,
// and the `Suggestion 💡:` form pr-review-comments.md documents. The bulb is
// REQUIRED on the second one, because the bare word is also the fence keyword
// (```suggestion) and matching it would fire on every comment that ships the
// affordance correctly.
const FIX_LABEL_RE = /\bfix\s+idea\b|\bsuggestion\s*💡/i
// A digit run that is not part of an identifier, a decimal, a version, or a
// percent. Leading guard rejects a preceding word char, dot, dollar, dash, or
// slash so `MAX_2`, `1.5`, `$1`, `v2`, and `a/2` are all skipped.
const BARE_LITERAL_RE = /(?<![\w.$/-])(\d{2,})(?![\w.%])/g
// A line that DEFINES a constant, which is the one place a literal belongs.
const DEFINITION_RE =
  /^\s*(?:export\s+)?(?:const|final|let|static|var)\b|^\s*[A-Z][A-Z0-9_]*\s*[:=]/
// A comment line in the languages the vowen reviews. Sorted alphanumerically
// per vowen/sort-regex-alternations; safe here because no alternative is a
// prefix of another, so first-match order cannot change what this accepts.
const COMMENT_LINE_RE = /^\s*(?:#|--|\*|\/\*|\/\/)/

/**
 * Every ```suggestion block in a comment body, in order.
 */
export function suggestionBlocks(body: string): string[] {
  const blocks: string[] = []
  SUGGESTION_RE.lastIndex = 0
  let match = SUGGESTION_RE.exec(body)
  while (match) {
    blocks.push((match[2] ?? '').replace(/^\n/, '').replace(/\n$/, ''))
    match = SUGGESTION_RE.exec(body)
  }
  return blocks
}

/**
 * The prose above the first suggestion block, which is the part a reader reads
 * before deciding to look at the code.
 */
export function leadProse(body: string): string {
  const at = body.search(/^\s{0,3}`{3,}suggestion\s*$/m)
  return (at === -1 ? body : body.slice(0, at)).trim()
}

/**
 * Sentence count for a prose block, with code spans removed first so a period
 * inside `res.status(404)` does not read as a sentence end.
 */
export function proseSentenceCount(text: string): number {
  const withoutCode = text.replace(/`[^`]*`/g, 'X')
  const sentences = withoutCode
    .split(/[.!?](?:\s|$)/)
    .map(part => part.trim())
    .filter(Boolean)
  return sentences.length
}

/**
 * Percentage of non-blank lines that are comments, which is the number to
 * match against the target file. Returns 0 for an empty block.
 */
export function commentDensity(code: string): number {
  const lines = code.split(/\r?\n/).filter(line => line.trim())
  if (!lines.length) {
    return 0
  }
  const comments = lines.filter(line => COMMENT_LINE_RE.test(line)).length
  return Math.round((100 * comments) / lines.length)
}

/**
 * Bare numeric literals in suggested code that are worth naming. Skips any
 * line that defines a constant, since that is where the literal belongs, and
 * skips comment lines, where a number is prose.
 */
export function bareLiterals(code: string): string[] {
  const found: string[] = []
  const lines = code.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (COMMENT_LINE_RE.test(line) || DEFINITION_RE.test(line)) {
      continue
    }
    BARE_LITERAL_RE.lastIndex = 0
    let match = BARE_LITERAL_RE.exec(line)
    while (match) {
      found.push(match[1]!)
      match = BARE_LITERAL_RE.exec(line)
    }
  }
  return [...new Set(found)]
}

/**
 * The text before a body's first `<details>` fold, trimmed — the escape
 * valve BOTH new rules layer on top of their measurement: content already
 * folded away is not part of what a reader sees without expanding it, so it
 * never counts against a length/sentence/table cap. Returns the whole body,
 * trimmed, when no fold exists.
 */
export function foldLede(body: string): string {
  const at = body.search(DETAILS_TAG_RE)
  return (at === -1 ? body : body.slice(0, at)).trim()
}

/**
 * True when `body` reads as a clean-bill-of-health verdict — the exact shape
 * of the owner-reported incident `brief-summary-intro` and this function's
 * tighter companion caps exist to fix.
 */
export function isCleanBillOfHealth(body: string): boolean {
  const lower = body.toLowerCase()
  return CLEAN_BILL_PHRASES.some(phrase => lower.includes(phrase))
}

/**
 * True when `text` carries a markdown table row (`| a | b |`).
 */
export function hasMarkdownTable(text: string): boolean {
  return MARKDOWN_TABLE_ROW_RE.test(text)
}

/**
 * The blocking-safe brevity finding for ONE inline comment's lead prose, or
 * undefined when it passes. Layers `foldLede` (the `<details>` escape valve)
 * UNDER `leadProse` (this module's own anchor: text before the first fenced
 * suggestion block) so a comment that folds its excess evidence is judged
 * on what is left outside the fold, not on everything it wrote. Tightens to
 * the clean-bill caps when `isCleanBillOfHealth` matches.
 *
 * `pr-comment-brevity-guard` calls this directly (not `reviewCommentSmells`)
 * so a future unrelated smell added to that function's advisory set can
 * never become blocking by accident; `reviewCommentSmells` itself calls this
 * SAME function for its own terse-prose check, so there is one
 * implementation behind both callers.
 */
export function inlineBrevitySmell(
  body: string,
): ReviewCommentSmell | undefined {
  const visible = foldLede(body)
  const lead = leadProse(visible).replace(FENCED_CODE_BLOCK_RE, ' ').trim()
  if (!lead) {
    return undefined
  }
  const cleanBill = isCleanBillOfHealth(body)
  const maxWords = cleanBill
    ? CLEAN_BILL_INLINE_MAX_WORDS
    : MAX_INLINE_PROSE_WORDS
  const maxSentences = cleanBill
    ? CLEAN_BILL_INLINE_MAX_SENTENCES
    : MAX_INLINE_PROSE_SENTENCES
  const rule: ReviewCommentRuleId = cleanBill
    ? 'clean-bill-of-health'
    : 'terse-prose'
  const words = countProseWords(lead)
  if (words > maxWords) {
    return {
      detail: `Trim to ${maxWords} words and let the suggestion carry the rest.`,
      rule,
      where: `${words} words of lead prose`,
    }
  }
  const sentences = proseSentenceCount(lead)
  if (sentences > maxSentences) {
    return {
      detail: `Split or cut: ${maxSentences} sentences is the ceiling before a comment reads as a paragraph.`,
      rule,
      where: `${sentences} sentences of lead prose`,
    }
  }
  return undefined
}

/**
 * The blocking-safe brevity finding for a review's TOP-LEVEL intro (the text
 * before its first `<details>` section), or undefined when it passes.
 * `pr-comment-brevity-guard` calls this directly for the exact same
 * one-implementation-two-callers reason `inlineBrevitySmell` documents.
 *
 * The intro is fence-stripped before measuring: unlike an inline comment's
 * `leadProse` (which stops at the first ```suggestion fence by construction),
 * a summary intro stops at `<details>` instead and may still legitimately
 * carry a VISIBLE suggestion block before that cut point.
 */
export function summaryIntroSmell(
  body: string,
): ReviewCommentSmell | undefined {
  const visible = foldLede(body).replace(FENCED_CODE_BLOCK_RE, ' ')
  const heading = visible.search(/^#{1,6}\s/m)
  const intro = (heading === -1 ? visible : visible.slice(0, heading)).trim()
  if (!intro) {
    return undefined
  }
  const cleanBill = isCleanBillOfHealth(body)
  const maxChars = cleanBill ? CLEAN_BILL_INTRO_CHARS : MAX_SUMMARY_INTRO_CHARS
  const rule: ReviewCommentRuleId = cleanBill
    ? 'clean-bill-of-health'
    : 'brief-summary-intro'
  if (intro.length > maxChars) {
    return {
      detail: `Trim the intro to ${maxChars} characters. Keep findings and impact visible under headings; fold only supplemental evidence.`,
      rule,
      where: `${intro.length}-character intro`,
    }
  }
  const sentences = proseSentenceCount(intro)
  if (sentences > MAX_SUMMARY_INTRO_SENTENCES) {
    return {
      detail: `Trim the intro to ${MAX_SUMMARY_INTRO_SENTENCES} sentences. Keep findings visible under headings; fold only supplemental evidence.`,
      rule,
      where: `${sentences}-sentence intro`,
    }
  }
  if (hasMarkdownTable(intro)) {
    return {
      detail:
        'Move the table under <details> - a table is evidence, not the one-line intro.',
      rule: 'brief-summary-intro',
      where: 'markdown table in the intro',
    }
  }
  return undefined
}

/**
 * Advisory findings against one inline review-comment body. Reports only what
 * is decidable from the comment text alone: the anchor rules and the density
 * rule need the diff and the target file, so they stay author-checked.
 */
export function reviewCommentSmells(body: string): ReviewCommentSmell[] {
  const smells: ReviewCommentSmell[] = []
  const lead = leadProse(body)

  // The same blocking-safe function `pr-comment-brevity-guard` calls
  // directly — one implementation, two callers, so this advisory scan and
  // the guard can never drift on what counts as too much lead prose.
  const brevity = inlineBrevitySmell(body)
  if (brevity) {
    smells.push(brevity)
  }

  ROLE_WORD_RE.lastIndex = 0
  let roleMatch = ROLE_WORD_RE.exec(lead)
  while (roleMatch) {
    smells.push({
      detail:
        'Name the file instead, so the reader does not have to ask which one.',
      rule: 'name-the-file',
      where: roleMatch[0],
    })
    roleMatch = ROLE_WORD_RE.exec(lead)
  }

  const blocks = suggestionBlocks(body)

  // A prose fix on a surface that can commit a patch. Only fires when no block
  // is present at all: a comment carrying both is describing the residue the
  // suggestion does not cover, which is correct.
  if (!blocks.length && FIX_LABEL_RE.test(body)) {
    smells.push({
      detail:
        'On GitHub, ship the fix as a ```suggestion block instead. Keep the label only if the fix spans files or needs judgement.',
      rule: 'prefer-native-suggestion',
      where: 'Suggestion label with no suggestion block',
    })
  }

  for (let i = 0, { length } = blocks; i < length; i += 1) {
    const literals = bareLiterals(blocks[i]!)
    if (literals.length) {
      smells.push({
        detail: `Name these as constants, or say why the file's convention keeps them literal: ${literals.join(', ')}.`,
        rule: 'name-the-constant',
        where: `suggestion ${i + 1}`,
      })
    }
  }

  return smells
}
