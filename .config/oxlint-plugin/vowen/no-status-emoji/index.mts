/* oxlint-disable vowen/no-status-emoji -- this file IS the rule definition */
// Emoji literals are lookup-table data, not real usage.

/**
 * @file Ban status-symbol emoji literals (✓ ✔ ❌ ✗ ⚠ ⚠️ ❗ ✅ ❎ ☑) inside string
 *   literals. Vowen script output uses plain text through
 *   visual prefix via `logger.success()` / `logger.fail()` / `logger.warn()`
 *   etc. Hand-rolling the symbols fragments the visual style and bypasses
 *   theme-aware color. Autofix: when the literal is the FIRST argument to
 *   `console.log` / `console.error` / `logger.log` (no semantic logger method
 *   specified) AND only one symbol leads the string, rewrite to the matching
 *   `logger.<method>(...)`. Otherwise emit a warning without a fix (the human
 *   picks the right method).
 */

/* oxlint-disable vowen/no-status-emoji -- this rule defines the emoji table */
// This rule defines the emoji table it bans.

import type {
  AstNode,
  RuleContext,
  RuleFix,
  RuleFixer,
} from '../../lib/rule/types.mts'

const EMOJI_TO_METHOD = {
  '☑': 'success',
  '⚠': 'warn',
  '⚠️': 'warn',
  '✅': 'success',
  '✓': 'success',
  '✔': 'success',
  '✗': 'fail',
  '❌': 'fail',
  '❎': 'fail',
  '❗': 'warn',
}
/* oxlint-enable vowen/no-status-emoji */

const EMOJI = Object.keys(EMOJI_TO_METHOD)

const EMOJI_LEAD_RE = new RegExp(
  `^\\s*(${EMOJI.map(e => e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\s*`,
)

// A DECORATIVE emoji leading a message: the broom, link, and siren that four
// hooks used to open with. Distinct from the status symbols above, which map to
// a logger method - these map to nothing, because the hook name that follows
// already says who spoke.
//
// Anchored at the start on purpose. An emoji further inside a string is data: a
// lookup table, a pattern matching some other tool's output, a doc example. Only
// the leading position is a visual prefix, and only the prefix is the fault.
//
// The raised hand is exempt. `🖐 HUMAN GATE` is a required marker, and
// `human-gate-ends-turn-guard` and `silent-guard-compliance-guard` both key on
// it to tell a surfaced gate apart from an ordinary reply.
const HUMAN_GATE_HAND = '\u{1F590}'
// The glyph must be FOLLOWED by text. A prefix decorates a message; a string
// that is only the glyph is data - a spinner frame, a lookup value, a symbol
// some other renderer places. vowen-lib's pulse spinner holds
// `const lightning = '⚡︎'`, and reading that as a decorated message
// turned a terminal animation into a lint error the moment this rule synced.
// An optional variation selector rides along, since a text-style glyph carries
// U+FE0E and an emoji-style one U+FE0F.
// oxlint-disable-next-line vowen/require-regex-comment -- documented above
const DECORATIVE_LEAD_RE =
  /^\s*([\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}])[\u{FE0E}\u{FE0F}]?\s+\S/u

function isLoggerFixTarget(objectName: string, propName: string): boolean {
  return (
    (objectName === 'console' &&
      ['log', 'error', 'warn', 'info'].includes(propName)) ||
    (objectName === 'logger' && (propName === 'info' || propName === 'log'))
  )
}

/**
 * @type {import('eslint').Rule.RuleModule}
 */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Ban status-symbol emoji literals; use the logger.',
      category: 'Best Practices',
      recommended: true,
    },
    fixable: 'code',
    messages: {
      banned:
        'Status-symbol emoji "{{emoji}}" — use plain text and route script output through getScriptLogger() from .vowen/scripts/process/script-output.mts.',
      bannedAmbiguous:
        'Status-symbol emoji "{{emoji}}" — use a logger method (success/fail/warn/info) instead of an inline symbol.',
      bannedDecorative:
        'Decorative emoji "{{emoji}}" leads this message — drop it; the hook or logger name already says who is speaking.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    /**
     * Find any banned emoji in a string. Returns the first match.
     */
    function findEmoji(value: string): string | undefined {
      for (let i = 0, { length } = EMOJI; i < length; i += 1) {
        const emoji = EMOJI[i]!
        if (value.includes(emoji)) {
          return emoji
        }
      }
      return undefined
    }

    /**
     * If the string `value` LEADS with a known emoji + whitespace, return {
     * emoji, restAfter } where restAfter is the string with the leading
     * emoji+spaces stripped. Otherwise null.
     */
    interface LeadInfo {
      emoji: string
      restAfter: string
    }

    function leadingEmoji(value: string): LeadInfo | undefined {
      const match = EMOJI_LEAD_RE.exec(value)
      if (!match) {
        return undefined
      }
      return {
        emoji: match[1]!,
        restAfter: value.slice(match[0].length),
      }
    }

    /**
     * Try to autofix by rewriting `console.log('✓ Done')` →
     * `logger.success('Done')`. Returns a fixer function or null.
     */
    function tryFix(
      node: AstNode<'Literal'>,
      literalNode: AstNode<'Literal'>,
      leadInfo: LeadInfo,
    ): ((fixer: RuleFixer) => RuleFix[]) | undefined {
      const method = (EMOJI_TO_METHOD as Record<string, string>)[leadInfo.emoji]
      /* c8 ignore start - leadInfo.emoji is always in EMOJI_TO_METHOD, regex is built from its keys*/
      if (!method) {
        return undefined
      }
      /* c8 ignore stop */

      // Only fix when the parent is a CallExpression and the literal
      // is the first argument. Otherwise leave to the human.
      const parent = node.parent
      if (!parent || parent.type !== 'CallExpression') {
        return undefined
      }
      if (parent.arguments[0] !== literalNode) {
        return undefined
      }

      const callee = parent.callee
      if (callee.type !== 'MemberExpression') {
        return undefined
      }

      const objectName =
        callee.object.type === 'Identifier' ? callee.object.name : undefined
      const propName =
        callee.property.type === 'Identifier' ? callee.property.name : undefined
      if (!objectName || !propName) {
        return undefined
      }

      if (!isLoggerFixTarget(objectName, propName)) {
        return undefined
      }

      // Build the replacement.
      if (!literalNode.raw) {
        return undefined
      }
      const quote = literalNode.raw[0]!
      const newLiteral = `${quote}${leadInfo.restAfter.replace(new RegExp(quote, 'g'), () => '\\' + quote)}${quote}`

      return (fixer: RuleFixer) => [
        fixer.replaceText(callee, `logger.${method}`),
        fixer.replaceText(literalNode, newLiteral),
      ]
    }

    function reportLiteral(node: AstNode, value: string | undefined) {
      if (!value) {
        return
      }

      const emoji = findEmoji(value)
      if (!emoji) {
        const decorative = DECORATIVE_LEAD_RE.exec(value)
        if (decorative && decorative[1] !== HUMAN_GATE_HAND) {
          context.report({
            node,
            messageId: 'bannedDecorative',
            data: { emoji: decorative[1]! },
          })
        }
        return
      }

      const leadInfo = leadingEmoji(value)
      const method = leadInfo
        ? (EMOJI_TO_METHOD as Record<string, string>)[leadInfo.emoji]
        : undefined

      if (leadInfo && method) {
        const fix =
          node.type === 'Literal' ? tryFix(node, node, leadInfo) : undefined
        context.report({
          node,
          messageId: 'banned',
          data: { emoji: leadInfo.emoji, method },
          ...(fix ? { fix } : {}),
        })
      } else {
        context.report({
          node,
          messageId: 'bannedAmbiguous',
          data: { emoji },
        })
      }
    }

    return {
      Literal(node: AstNode<'Literal'>) {
        reportLiteral(
          node,
          typeof node.value === 'string' ? node.value : undefined,
        )
      },
      TemplateElement(node: AstNode<'TemplateElement'>) {
        if (node.value && typeof node.value.cooked === 'string') {
          // Treat template-string segments like literals for detection only.
          reportLiteral(node, node.value.cooked)
        }
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
