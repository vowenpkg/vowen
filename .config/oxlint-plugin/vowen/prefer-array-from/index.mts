/*
 * @file `Array.from(x)` instead of `Array.prototype.slice.call(x)`.
 *
 *   `Array.prototype.slice.call` is an ES5 idiom for turning an array-like
 *   into a real array. Every runtime the vowen targets has `Array.from`, which
 *   says what it does in one call instead of borrowing a method off a
 *   prototype and reading `.call` to work out the receiver.
 *
 *   It also handles more: `Array.from` takes any iterable, so a `NodeList`, a
 *   `Set`, or a generator all work, where `slice.call` needs a `length` and
 *   indexed keys.
 *
 *   Matched shapes, all rewritten to `Array.from(<arg>)`:
 *
 *   - `Array.prototype.slice.call(x)`
 *   - `[].slice.call(x)`
 *
 *   NOT matched, because the result is not a plain conversion:
 *
 *   - A second argument (`slice.call(x, 1)`) is a real slice, so the
 *     equivalent is `Array.from(x).slice(1)` rather than a drop-in swap. The
 *     rule leaves it alone rather than guess at intent.
 *   - `x.slice()` on something already an array, which needs no conversion.
 *
 *   Allowed (skipped): the plugin's own rules/ + test/ files, which carry
 *   these shapes as fixture data, and any call carrying a
 *   `oxlint-disable-next-line vowen/prefer-array-from` comment.
 */

import { makeBypassChecker } from '../../lib/comment/markers.mts'
import { isPluginSelfFile } from '../../lib/vowen/paths.mts'

import type { AstNode, RuleContext, RuleFixer } from '../../lib/rule/types.mts'

interface MemberLike {
  computed?: boolean | undefined
  object?: AstNode | undefined
  property?: { name?: string | undefined } | undefined
  type?: string | undefined
}

interface IdentifierLike {
  name?: string | undefined
  type?: string | undefined
}

/**
 * The property name of a non-computed member expression, or undefined.
 *
 * Computed access is skipped on purpose: `a['slice']` reaches the same method
 * but a rewrite would have to prove the key is that literal string, and the
 * shape this rule exists for is never written that way.
 */
export function memberPropertyName(node: AstNode): string | undefined {
  const member = node as MemberLike
  if (member.type !== 'MemberExpression' || member.computed === true) {
    return undefined
  }
  return member.property?.name
}

/**
 * Whether `node` is `Array.prototype` or an empty array literal, the two
 * receivers the borrowed-slice idiom uses.
 */
export function isSliceBorrowSource(node: AstNode | undefined): boolean {
  if (!node) {
    return false
  }
  const asArray = node as {
    elements?: unknown[] | undefined
    type?: string | undefined
  }
  if (asArray.type === 'ArrayExpression') {
    return (asArray.elements?.length ?? 0) === 0
  }
  if (memberPropertyName(node) !== 'prototype') {
    return false
  }
  const object = (node as MemberLike).object as IdentifierLike | undefined
  return object?.type === 'Identifier' && object.name === 'Array'
}

/**
 * Whether `node` is a `<source>.slice.call` callee.
 */
export function isBorrowedSliceCall(node: AstNode): boolean {
  if (memberPropertyName(node) !== 'call') {
    return false
  }
  const sliceMember = (node as MemberLike).object
  if (!sliceMember || memberPropertyName(sliceMember) !== 'slice') {
    return false
  }
  return isSliceBorrowSource((sliceMember as MemberLike).object)
}

const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Use `Array.from(x)` instead of borrowing `Array.prototype.slice.call(x)` to convert an array-like.',
      category: 'Stylistic Issues',
      recommended: true,
    },
    fixable: 'code',
    messages: {
      borrowedSlice:
        '`{{source}}.slice.call(x)` converts an array-like the ES5 way; use `Array.from(x)`.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    // This rule's own source + fixtures carry the borrowed-slice shape as data.
    if (isPluginSelfFile(context)) {
      return {}
    }
    const hasBypassComment = makeBypassChecker(
      context,
      'vowen/prefer-array-from',
    )
    const sourceCode = context.getSourceCode
      ? context.getSourceCode()
      : context.sourceCode

    return {
      CallExpression(node: AstNode<'CallExpression'>) {
        const call = node as {
          arguments?: AstNode[] | undefined
          callee?: AstNode | undefined
        }
        const callee = call.callee
        if (!callee || !isBorrowedSliceCall(callee)) {
          return
        }
        // Exactly one argument is a plain conversion. A second is a real
        // slice, where the equivalent needs a trailing `.slice(n)` rather than
        // a drop-in swap.
        const args = call.arguments ?? []
        if (args.length !== 1) {
          return
        }
        if (hasBypassComment(node)) {
          return
        }
        const sliceMember = (callee as MemberLike).object as MemberLike
        const source =
          (sliceMember.object as { type?: string | undefined })?.type ===
          'ArrayExpression'
            ? '[]'
            : 'Array.prototype'
        context.report({
          node,
          messageId: 'borrowedSlice',
          data: { source },
          fix(fixer: RuleFixer) {
            const argText = sourceCode.getText(args[0]!) as string
            return fixer.replaceText(node, `Array.from(${argText})`)
          },
        })
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
