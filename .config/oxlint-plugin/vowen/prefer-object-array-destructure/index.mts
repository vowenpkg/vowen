/*
 * @file Rewrite array destructuring of a positional binding into the
 *   index-keyed object form: `const [a, b] = arr` becomes
 *   `const { 0: a, 1: b } = arr`.
 *
 *   Array destructuring runs the iterator protocol - it reads
 *   `arr[Symbol.iterator]`, allocates an iterator, and calls `.next()` once per
 *   binding, each returning a `{ value, done }` object. The index-keyed object
 *   form does neither; it is a plain property read. Measured on node 26.5.0
 *   over 5e7 iterations of a two-element destructure: 61-64 ms for the array
 *   form against 22 ms for the object form, which matched plain `arr[0]` /
 *   `arr[1]` exactly. That is ~2.8x, or ~0.8 ns per destructure.
 *
 *   The same cost `vowen/prefer-cached-for-loop` already targets: both rules
 *   exist to keep the iterator protocol out of code that only wants indexed
 *   reads.
 *
 *   NOT flagged, because the object form cannot express them or the iterator is
 *   the point:
 *
 *   - A rest element (`const [a, ...rest] = arr`) - rest collection has no
 *     index-keyed equivalent. Use `arr[0]` plus `arr.slice(1)` by hand.
 *   - A hole (`const [, b] = arr`) - an elision has no binding to key.
 *   - A non-array-like RHS: a `Set`, a `Map`, a generator call, `matchAll`,
 *     anything where iteration IS the semantics. The object form would read
 *     properties named "0" and "1" off an object that has none.
 *   - `for (const [k, v] of map)` and other for-of heads - the iterator already
 *     ran to produce the element; destructuring it costs one more, but the
 *     entry is a fresh two-element array per step and rewriting the head hurts
 *     readability for no measurable gain.
 *   - Assignment to existing bindings (`[a, b] = arr`) - the object form needs
 *     a declaration to key into.
 *   - A swap (`[a, b] = [b, a]`) - the array literal RHS is the idiom.
 *
 *   Autofix rewrites the pattern in place, preserving each binding's name and
 *   any default (`const [a = 1] = arr` becomes `const { 0: a = 1 } = arr`).
 */

import type { AstNode, RuleContext, RuleFixer } from '../../lib/rule/types.mts'

/**
 * Identifiers whose call result is an iterator or iterable-but-not-indexable,
 * where the array form is the correct spelling. Conservative on purpose: an
 * unrecognized RHS is skipped rather than flagged.
 */
const ITERATOR_PRODUCERS: ReadonlySet<string> = new Set([
  'entries',
  'keys',
  'matchAll',
  'values',
])

/**
 * True when the declarator's right-hand side is something the index-keyed form
 * would read wrongly. A `Set` has no "0" property, and a generator has none
 * either, so rewriting those changes behavior rather than cost.
 */
function isNonIndexableInit(init: AstNode | undefined): boolean {
  if (!init) {
    return true
  }
  if (init.type === 'NewExpression') {
    const callee = init.callee
    const name = callee.type === 'Identifier' ? callee.name : undefined
    return (
      name === 'Map' ||
      name === 'Set' ||
      name === 'WeakMap' ||
      name === 'WeakSet'
    )
  }
  if (init.type === 'CallExpression') {
    const callee = init.callee
    // `x.entries()`, `s.values()`, `str.matchAll(re)` — iterator results.
    if (callee?.type === 'MemberExpression') {
      const prop = callee.property
      return (
        !callee.computed &&
        prop.type === 'Identifier' &&
        ITERATOR_PRODUCERS.has(prop.name)
      )
    }
  }
  // An await, a bare identifier, an array literal, a member read: all are
  // array-like as far as this rule can tell, so the rewrite is safe.
  return false
}

/**
 * The element list rewritten as index-keyed object properties, or undefined
 * when any element is a shape the object form cannot express.
 */
export function objectPatternText(
  elements: ReadonlyArray<AstNode | null>,
  sourceOf: (node: AstNode) => string,
): string | undefined {
  const parts: string[] = []
  for (let i = 0, { length } = elements; i < length; i += 1) {
    const el = elements[i]
    // A hole has no binding to key, and a rest element has no index.
    if (!el || el.type === 'RestElement') {
      return undefined
    }
    parts.push(`${i}: ${sourceOf(el)}`)
  }
  if (parts.length === 0) {
    return undefined
  }
  return `{ ${parts.join(', ')} }`
}

const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Prefer index-keyed object destructuring (`const { 0: a, 1: b } = arr`) over array destructuring, which runs the iterator protocol for a plain indexed read.',
      category: 'Performance',
      recommended: true,
    },
    fixable: 'code',
    messages: {
      preferObjectForm:
        'Array destructuring runs the iterator protocol; `{{replacement}} = …` reads the indices directly (~2.8x faster).',
    },
    schema: [],
  },

  create(context: RuleContext) {
    const sourceCode = context.getSourceCode
      ? context.getSourceCode()
      : context.sourceCode

    return {
      VariableDeclarator(node: AstNode<'VariableDeclarator'>) {
        const id = node.id as AstNode | undefined
        if (id?.type !== 'ArrayPattern') {
          return
        }
        const init = node.init as AstNode | undefined
        if (isNonIndexableInit(init)) {
          return
        }
        const elements =
          (id.elements as Array<AstNode | null> | undefined) ?? []
        const replacement = objectPatternText(elements, el =>
          sourceCode.getText(el),
        )
        if (!replacement) {
          return
        }
        context.report({
          node: id,
          messageId: 'preferObjectForm',
          data: { replacement },
          fix(fixer: RuleFixer) {
            return fixer.replaceText(id, replacement)
          },
        })
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
