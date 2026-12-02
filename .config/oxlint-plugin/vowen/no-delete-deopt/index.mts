/**
 * @file Forbid `delete` on object properties (`delete obj.prop`, `delete obj[key]`)
 *   because V8 transitions the object to permanent slow dictionary mode.
 *   Prefer omitting the property at construction, assigning `undefined`, or
 *   using a `Map`. `delete process.env.X` is allowed by default.
 */

import { makeBypassChecker } from '../../lib/comment/markers.mts'
import type { AstNode, RuleContext } from '../../lib/rule/types.mts'

function isProcessEnvMember(target: AstNode<'MemberExpression'>): boolean {
  const obj = target.object
  return (
    obj?.type === 'MemberExpression' &&
    !obj.computed &&
    obj.object?.type === 'Identifier' &&
    obj.object.name === 'process' &&
    obj.property?.type === 'Identifier' &&
    obj.property.name === 'env'
  )
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Forbid `delete` on object properties because V8 transitions objects to slow dictionary mode.',
      category: 'Performance',
      recommended: true,
    },
    messages: {
      deleteDeopt:
        'Avoid `delete` on object properties because V8 transitions the object to slow dictionary mode. Omit the property at construction, assign `undefined`, or use a `Map`.',
    },
    schema: [
      {
        type: 'object',
        properties: {
          allowProcessEnv: {
            type: 'boolean',
          },
        },
        additionalProperties: false,
      },
    ],
  },

  create(context: RuleContext) {
    const hasBypassComment = makeBypassChecker(
      context,
      'vowen/no-delete-deopt',
    )
    const firstOption = context.options?.[0] as
      | { allowProcessEnv?: boolean | undefined }
      | undefined
    const allowProcessEnv = firstOption?.allowProcessEnv !== false

    return {
      UnaryExpression(node: AstNode<'UnaryExpression'>) {
        if (node.operator !== 'delete') {
          return
        }
        const arg =
          node.argument?.type === 'ChainExpression'
            ? node.argument.expression
            : node.argument
        if (arg?.type !== 'MemberExpression') {
          return
        }
        if (allowProcessEnv && isProcessEnvMember(arg)) {
          return
        }
        if (!hasBypassComment(node)) {
          context.report({
            node,
            messageId: 'deleteDeopt',
          })
        }
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
