/**
 * @file Forbid hard-coded parent-path ascents from `__dirname`. Directory depth
 *   changes make those paths fragile; use `findPackageJson(import.meta.url)`
 *   from `.vowen/scripts/paths/runtime.mts` to locate the nearest package
 *   manifest.
 */

import type { AstNode, RuleContext } from '../../lib/rule/types.mts'

/**
 * Count consecutive `'..'` string literals starting at `args[1]`. Stop
 * counting at the first non-`'..'` segment (e.g. `'..', '..', 'fixtures',
 * 'foo.json'` counts 2, which is enough to flag).
 */
function countLeadingAscents(args: AstNode[]): number {
  let ascentCount = 0
  for (let i = 1; i < args.length; i += 1) {
    const arg = args[i]
    if (
      arg?.type === 'Literal' &&
      typeof arg.value === 'string' &&
      arg.value === '..'
    ) {
      ascentCount += 1
      continue
    }
    break
  }
  return ascentCount
}

/**
 * Name of the `path` method being called (`join` / `resolve`), or undefined
 * when the callee is not a non-computed `path.<method>` member call.
 */
function pathAscentMethodName(callee: AstNode): string | undefined {
  if (
    callee.type !== 'MemberExpression' ||
    callee.computed ||
    callee.object.type !== 'Identifier' ||
    callee.object.name !== 'path' ||
    callee.property.type !== 'Identifier'
  ) {
    return undefined
  }
  const method = callee.property.name
  if (method !== 'join' && method !== 'resolve') {
    return undefined
  }
  return method
}

const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Prefer findPackageJson(import.meta.url) from .vowen/scripts/paths/runtime.mts over hard-coded parent-path ascents.',
      category: 'Best Practices',
      recommended: true,
    },
    fixable: undefined,
    messages: {
      preferFindUpPackageJson:
        '`{{call}}(__dirname, {{ascent}})` is fragile; use `path.dirname(findPackageJson(import.meta.url))` from .vowen/scripts/paths/runtime.mts.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    return {
      CallExpression(node: AstNode<'CallExpression'>) {
        const method = pathAscentMethodName(node.callee)
        if (!method) {
          return
        }
        const args = node.arguments
        if (!args || args.length < 3) {
          // Need at least __dirname + two segments to trip the rule.
          return
        }
        // First arg must be the identifier `__dirname` literally.
        if (args[0]?.type !== 'Identifier' || args[0].name !== '__dirname') {
          return
        }
        const ascentCount = countLeadingAscents(args)
        if (ascentCount < 2) {
          return
        }
        const ascentArgs = Array(ascentCount).fill("'..'").join(', ')
        context.report({
          node,
          messageId: 'preferFindUpPackageJson',
          data: {
            call: `path.${method}`,
            ascent: ascentArgs,
            count: String(ascentCount),
          },
        })
      },
    }
  },
}

export default rule
