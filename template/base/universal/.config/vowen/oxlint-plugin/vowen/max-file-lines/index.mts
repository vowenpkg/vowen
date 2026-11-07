/*
 * @file Per CLAUDE.md "File size" rule: Source files have a soft cap of 500
 *   lines and a hard cap of 1000 lines. Past those thresholds, split the file
 *   along its natural boundaries. Two enforcement levels:
 *
 *   - > 500 lines (soft band, 501–1000): the keel lint runner counts a
 *     thresholded tech-debt warning; the file should split. A marker is ignored.
 *   - > 1000 lines, hard cap: error. No autofix — splitting requires judgment
 *     about where the natural boundaries are.
 *
 *   The marker exempts ONLY a file past the HARD cap (>1000): the rare genuine
 *   case where one cohesive unit (a single function that needs the space, a
 *   generated artifact, an exhaustive table) truly can't split. Form:
 *   `max-file-lines: <category> — <reason>` — a category word naming WHAT the
 *   file is (parser, state-machine, table, cli, …) plus a `—`/`-`/`:`-separated
 *   reason for WHY it can't split. The filler word `legitimate` is NOT a category
 *   it was the loophole that let a padded test dodge splitting. Say what the
 *   file is, not that you deem it acceptable. A soft-band file CANNOT use this
 *   marker to dodge the cap — the cap forces the split.
 *
 *   Generated artifacts: the rule trusts .config/vowen/oxlintrc.json's
 *   ignorePatterns to keep generated files out of scope.
 */

import type { AstNode, RuleContext } from '../../lib/rule-types.mts'
import { MAX_FILE_HEADER_COMMENT_LINES } from '../../lib/comment-markers.mts'
import { isLockstepMirror } from '../../lib/lockstep-mirror.mts'
import { HARD_FILE_LINE_LIMIT } from '../../../../../scripts/vowen/constants/tech-debt.mts'

// A file self-exempts with `max-file-lines: <category> — <reason>`: a real
// category word (parser, state-machine, table, cli, …) followed by a `—`/`-`/
// `:`-separated justification. `<category> — <reason>` is the whole contract —
// the category names WHAT the file is, the reason says WHY it can't split. The
// filler word `legitimate` is NOT a category: `max-file-lines: legitimate …`
// does not exempt. "No blanket file exclusions" — say what it is, not that you
// deem it OK.
const BYPASS_RE = /max-file-lines:\s*(?!legitimate\b)[a-z][a-z-]*\s*[—:-]\s*\S/i

/**
 * @type {import('eslint').Rule.RuleModule}
 */
const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'The keel lint runner warns on files above 500 lines and blocks files above 1000 lines. Split along natural boundaries.',
      category: 'Best Practices',
      recommended: true,
    },
    messages: {
      hard: '{{lines}} lines — past the 1000-line hard cap. Split this file. See CLAUDE.md "File size".',
    },
    schema: [],
  },

  create(context: RuleContext) {
    // Verbatim upstream mirrors keep upstream's shape; see lib/lockstep-mirror.mts.
    if (isLockstepMirror(context)) {
      return {}
    }
    const sourceCode = context.getSourceCode
      ? context.getSourceCode()
      : context.sourceCode

    return {
      Program(node: AstNode<'Program'>) {
        // Trust the parser's location info — `loc.end.line` is the
        // 1-indexed line of the last token. Empty trailing lines are
        // counted as part of the source per the line-counting
        // convention CLAUDE.md uses.
        const lines = node.loc.end.line

        if (lines <= HARD_FILE_LINE_LIMIT) {
          return
        }

        // The bypass marker applies only past the hard cap.
        const leadingComments = sourceCode
          .getAllComments()
          .filter(c => c.loc.start.line <= MAX_FILE_HEADER_COMMENT_LINES)
        for (let i = 0, { length } = leadingComments; i < length; i += 1) {
          const c = leadingComments[i]!
          if (BYPASS_RE.test(c.value)) {
            return
          }
        }

        // Anchor the report at line 1 — the file as a whole is the
        // problem, not any specific node.
        context.report({
          loc: { line: 1, column: 0 },
          messageId: 'hard',
          data: { lines: String(lines) },
        })
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line keel/no-default-export -- oxlint plugin contract
export default rule
