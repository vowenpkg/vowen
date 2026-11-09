/**
 * @file The return-side twin of `options-null-proto`: a returned object
 *   literal reaches `Object.prototype` when a caller indexes it by key.
 */

import { normalizePath } from '../../../../../scripts/vowen/paths/normalize.mts'

import { makeBypassChecker } from '../../lib/comment-markers.mts'
import type { AstNode, RuleContext } from '../../lib/rule-types.mts'

/**
 * True when the literal already declares `__proto__`, in any position.
 */
function hasNullProtoProperty(node: AstNode<'ObjectExpression'>): boolean {
  const props = node.properties
  if (!Array.isArray(props)) {
    return false
  }
  for (let i = 0, { length } = props; i < length; i += 1) {
    const prop = props[i]
    if (prop?.type !== 'Property') {
      continue
    }
    const key = prop.key
    if (key?.type === 'Identifier' && key.name === '__proto__') {
      return true
    }
    if (key?.type === 'Literal' && key.value === '__proto__') {
      return true
    }
  }
  return false
}

/**
 * A literal built only of spreads inherits whatever its sources carry, so
 * normalizing it belongs to whoever built those.
 */
function isSpreadOnly(node: AstNode<'ObjectExpression'>): boolean {
  const props = node.properties
  if (!Array.isArray(props) || props.length === 0) {
    return false
  }
  return props.every(p => p?.type === 'SpreadElement')
}

const FUNCTION_VALUE_TYPES = new Set([
  'ArrowFunctionExpression',
  'FunctionExpression',
])

/**
 * A literal whose every value is a function is a handler table, a lint visitor
 * or a dispatch map, so its keys are a contract rather than data.
 */
function isMethodTable(node: AstNode<'ObjectExpression'>): boolean {
  const props = node.properties
  if (!Array.isArray(props) || props.length === 0) {
    return false
  }
  return props.every(
    p => p?.type === 'Property' && FUNCTION_VALUE_TYPES.has(p.value?.type),
  )
}

const FUNCTION_NODE_TYPES = new Set([
  'ArrowFunctionExpression',
  'FunctionDeclaration',
  'FunctionExpression',
])

/**
 * Whether the function returning `node` declares its return type.
 *
 * A DECLARED return type is closed: TypeScript's excess-property check rejects
 * `__proto__` against it, so the property cannot be added without an
 * `as <ReturnType>` cast the rule cannot derive. Reporting there trades a
 * prototype hazard for a type error, so the rule stays out and the annotation
 * itself is the contract a caller indexes against.
 *
 * An INFERRED return widens to whatever the literal holds, so `__proto__: null`
 * lands clean and the report is actionable.
 */
export function hasDeclaredReturnType(
  node: AstNode | null | undefined,
): boolean {
  let cur = node?.parent
  while (cur) {
    if (FUNCTION_NODE_TYPES.has(cur.type)) {
      return (
        'returnType' in cur &&
        cur.returnType !== undefined &&
        cur.returnType !== null
      )
    }
    cur = cur.parent
  }
  return false
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'A returned object literal needs `__proto__: null` so a caller indexing it cannot reach Object.prototype.',
      category: 'Best Practices',
      recommended: true,
    },
    messages: {
      banned:
        'Returned object literal inherits Object.prototype. Add `__proto__: null` as its first property.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    const hasBypassComment = makeBypassChecker(
      context,
      'keel/returned-object-null-proto',
    )

    // A test builds fixture and expectation literals constantly; the defense
    // is for what ships.
    const filename = context.filename ?? context.getFilename?.() ?? ''
    if (
      /\.test\.[cm]?[jt]sx?$/.test(filename) ||
      /\/test\//.test(normalizePath(filename))
    ) {
      return {}
    }

    function check(node: AstNode | null | undefined): void {
      if (!node || node.type !== 'ObjectExpression') {
        return
      }
      // An empty literal has no key to shadow.
      if (!node.properties?.length) {
        return
      }
      if (
        hasNullProtoProperty(node) ||
        isSpreadOnly(node) ||
        isMethodTable(node)
      ) {
        return
      }
      if (hasBypassComment(node)) {
        return
      }
      // A declared return type is closed, so the property cannot land without
      // a cast this rule cannot write.
      if (hasDeclaredReturnType(node)) {
        return
      }
      context.report({ node, messageId: 'banned' })
    }

    return {
      ReturnStatement(node: AstNode<'ReturnStatement'>) {
        check(node.argument)
      },
      // A concise arrow returns its literal with no ReturnStatement.
      ArrowFunctionExpression(node: AstNode<'ArrowFunctionExpression'>) {
        if (node.body?.type === 'ObjectExpression') {
          check(node.body)
        }
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line keel/no-default-export -- oxlint plugin contract
export default rule
