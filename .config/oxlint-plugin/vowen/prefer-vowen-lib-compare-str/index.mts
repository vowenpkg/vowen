/*
 * @file Vowen scripts should avoid independently re-deriving the same
 *   three-way string comparison. A comparator that drifts sorts a report or a generated file into a different
 *   order than its sibling does. Reports the inline ternary, report-only: a
 *   Vowen-local comparator should be selected or added to match the ordering
 *   semantics required by the call site.
 *
 *   Skips:
 *
 *   - `.claude/hooks/`, which is dependency-free on purpose. A hook compiles
 *     into the .cjs dispatch bundle and runs on a contributor's ambient node
 *     with no `node_modules` to resolve, so it reaches for
 *     `_shared/sorted-by.mts` instead. Flagging it there would teach an import
 *     that cannot resolve.
 *   - The helper's defining module.
 *   - a call site carrying
 *     `oxlint-disable-next-line vowen/prefer-vowen-lib-compare-str`.
 *
 */

/**
 * @type {import('eslint').Rule.RuleModule}
 */

import { makeBypassChecker } from '../../lib/comment/markers.mts'
import type { AstNode, RuleContext } from '../../lib/rule/types.mts'

/**
 * A numeric literal, counting the `-1` an author writes as a unary minus on
 * `1`. The parser gives no negative-number literal, so a shape test that only
 * reads `Literal` misses every descending branch.
 */
function numericValue(node: AstNode | undefined): number | undefined {
  if (!node) {
    return undefined
  }
  if (node.type === 'Literal' && typeof node.value === 'number') {
    return node.value
  }
  if (node.type === 'UnaryExpression' && node.operator === '-') {
    const inner = numericValue(node.argument)
    return inner === undefined ? undefined : -inner
  }
  return undefined
}

/**
 * The two operand names of `x <op> y`, when both sides are plain identifiers.
 * A comparator over member expressions or calls is a different sort and is
 * left alone.
 */
function identifierPair(
  node: AstNode | undefined,
  operator: string,
): [string, string] | undefined {
  if (
    node?.type !== 'BinaryExpression' ||
    node.operator !== operator ||
    node.left?.type !== 'Identifier' ||
    node.right?.type !== 'Identifier'
  ) {
    return undefined
  }
  return [node.left.name as string, node.right.name as string]
}

/**
 * True when the ternary is exactly the three-way compare: `a < b` yielding a
 * negative, `a > b` yielding a positive, and everything else zero, over the
 * same two operands in the same order both times.
 */
export function isThreeWayCompare(
  node: AstNode<'ConditionalExpression'>,
): boolean {
  const outer = identifierPair(node.test, '<')
  if (!outer) {
    return false
  }
  const lessValue = numericValue(node.consequent)
  if (lessValue === undefined || lessValue >= 0) {
    return false
  }
  const alternate = node.alternate
  if (alternate?.type !== 'ConditionalExpression') {
    return false
  }
  const inner = identifierPair(alternate.test, '>')
  if (!inner || inner[0] !== outer[0] || inner[1] !== outer[1]) {
    return false
  }
  const greaterValue = numericValue(alternate.consequent)
  if (greaterValue === undefined || greaterValue <= 0) {
    return false
  }
  return numericValue(alternate.alternate) === 0
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Consolidate repeated three-way string comparisons in a Vowen-local helper.',
      category: 'Best Practices',
      recommended: true,
    },
    messages: {
      banned:
        'Avoid duplicating this three-way string comparator; consolidate it in a Vowen-local helper with matching ordering semantics.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    const hasBypassComment = makeBypassChecker(
      context,
      'vowen/prefer-vowen-lib-compare-str',
    )
    const filename = context.getFilename?.() ?? context.physicalFilename ?? ''
    if (
      filename.includes('/.claude/hooks/') ||
      filename.includes('/src/sorts/')
    ) {
      return {}
    }
    return {
      ConditionalExpression(node: AstNode<'ConditionalExpression'>) {
        if (!isThreeWayCompare(node) || hasBypassComment(node)) {
          return
        }
        context.report({ node, messageId: 'banned' })
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
