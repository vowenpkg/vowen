/**
 * @file `vowen/no-ai-slop-prose` — forbid the vowen's AI-slop phrases in a
 *   comment, reading the SAME table the prose hooks read.
 *   WHY THIS RULE EXISTS, AND WHY IT IMPORTS RATHER THAN REDECLARES. Prose
 *   doctrine had two enforcement layers with two different models. The hooks
 *   (`anti-prose-guard`, `reply-prose-nudge`) read `AI_SLOP_PATTERNS`; the only
 *   prose lint rule, `no-prose-jargon`, carried a private regex. So a
 *   phrase banned in a reply stayed legal in a committed comment, and the two
 *   tables could drift apart without anything noticing.
 *   The split had a cause worth recording: `findAiSlop` answered only "does
 *   this text contain slop", which is all a hook needs to judge a whole reply.
 *   A lint rule must point at a line and column, and because the shared model
 *   could not supply one, the lint layer grew its own table instead of asking
 *   for a better API. The fix was to add {@link findAiSlopMatches} to the
 *   shared module, not to copy the patterns again.
 *   The layers are also not redundant. A hook fires at edit time and only in a
 *   harness that loads it — measured, the OpenCode bridge left every hook inert
 *   for a whole session. Lint runs from a script, so it holds regardless of
 *   harness. The same doctrine, enforced twice, failing independently.
 *   Escape hatch: `ai-slop: allow` on the line, matching the jargon rule's
 *   `shop-metaphor: allow` so both prose rules are escaped the same way.
 */

import {
  findAiSlopMatches,
  SLOP_ALLOW_LINE,
} from '../../../../packages/ai/catalog/hooks/vowen/_shared/ai/slop-patterns.mts'

import { normalizePath } from '../../../../.vowen/scripts/paths/normalize.mts'

import type { AstComment, AstNode, RuleContext } from '../../lib/rule/types.mts'

export { SLOP_ALLOW_LINE }

/**
 * Every slop hit in a comment's text, located relative to the comment.
 *
 * Pure + exported for the unit test. Delegates entirely: this rule owns no
 * patterns of its own, which is the point.
 */
export function slopInComment(text: string): ReadonlyArray<{
  column: number
  label: string
  line: number
  text: string
  why: string
}> {
  return findAiSlopMatches(text).map(match => ({
    __proto__: null,
    column: match.column,
    label: match.pattern.label,
    line: match.line,
    text: match.text,
    why: match.pattern.why,
  }))
}

/**
 * The pattern catalog itself, which must be able to NAME what it bans.
 *
 * Self-reference is definitional here, not an oversight: the module's comments
 * spell out `delve`, `tapestry` and the rest so a reader knows the table's
 * contents. Backtick- and quote-escaping covers most of that, but a docblock
 * explaining WHY a phrase is banned has to use the phrase in prose. Exempting
 * the definition site is narrower than weakening the patterns for everyone.
 */
export const PROSE_DEFINITION_SUFFIXES: readonly string[] = [
  '.claude/hooks/vowen/_shared/ai-slop-patterns.mts',
  '.config/oxlint-plugin/vowen/no-ai-slop-prose/index.mts',
]

/**
 * True when `filename` DEFINES the prose doctrine, in either tree.
 *
 * Both the pattern catalog and this rule have to quote what they ban in order
 * to explain it — the catalog in its table comments, the rule in the docblock
 * you are reading. Neither can express itself without tripping itself. Two
 * named files is a far narrower exemption than weakening the patterns for
 * every consumer.
 */
export function isProseDefinitionModule(filename: string): boolean {
  const normalized = normalizePath(filename)
  return PROSE_DEFINITION_SUFFIXES.some(suffix => normalized.endsWith(suffix))
}

/**
 * Collapse hits to ONE finding per pattern, phrases joined.
 *
 * A file that says `delve`, `tapestry` and `supercharge` has one problem —
 * purple prose — not three. Reporting each phrase separately buries that
 * behind repetition of the same explanation, and a reader scrolling four
 * identical remedies learns less than one line naming all four words.
 *
 * Order is first-seen, and duplicates collapse: repeating a word does not make
 * it a longer list.
 */
export function groupSlopHits(
  hits: ReadonlyArray<{
    column: number
    label: string
    line: number
    text: string
    why: string
  }>,
): Array<{ label: string; phrases: string[]; why: string }> {
  const byLabel = new Map<string, { phrases: string[]; why: string }>()
  for (let i = 0, { length } = hits; i < length; i += 1) {
    const hit = hits[i]!
    const entry = byLabel.get(hit.label)
    if (entry) {
      if (!entry.phrases.includes(hit.text)) {
        entry.phrases.push(hit.text)
      }
    } else {
      byLabel.set(hit.label, { phrases: [hit.text], why: hit.why })
    }
  }
  return [...byLabel.entries()].map(([label, entry]) => ({
    __proto__: null,
    label,
    phrases: entry.phrases,
    why: entry.why,
  }))
}

const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Forbid AI-slop prose in a comment, using the same pattern table the prose hooks enforce at edit time.',
      category: 'Stylistic Issues',
    },
    schema: [],
  },
  create(context: RuleContext) {
    return {
      Program(node: AstNode<'Program'>) {
        if (isProseDefinitionModule(String(context.filename ?? ''))) {
          return
        }
        const comments = context.sourceCode?.getAllComments?.() ?? []
        const hits: Array<{
          column: number
          label: string
          line: number
          text: string
          why: string
        }> = []
        let anchor: AstNode | AstComment = node
        for (let i = 0, { length } = comments; i < length; i += 1) {
          const comment = comments[i]!
          const found = slopInComment(String(comment.value ?? ''))
          if (found.length > 0) {
            anchor = comment ?? node
            hits.push(...found)
          }
        }
        const grouped = groupSlopHits(hits)
        for (let i = 0, { length } = grouped; i < length; i += 1) {
          const group = grouped[i]!
          const listed = group.phrases.map(phrase => `"${phrase}"`)
          const phrases =
            listed.length < 2
              ? (listed[0] ?? '')
              : `${listed.slice(0, -1).join(', ')} and ${listed.at(-1)}`
          context.report({
            node: anchor,
            message: `${group.label} ${phrases} — ${group.why} Escape with \`${SLOP_ALLOW_LINE}\` on the line.`,
          })
        }
      },
    }
  },
}

export default rule
