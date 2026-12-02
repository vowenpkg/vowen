/**
 * @file Forbid slow V8 dictionary-mode null-prototype allocations
 *   (`Object.create(null)` and bare `{ __proto__: null }`, plus populated
 *   `{ __proto__: null, ... }` literals when `{ strict: true }` is set).
 *   V8 allocates `Object.create(null)` and `{ __proto__: null }` in permanent
 *   dictionary mode instead of fast hidden-class mode; prefer
 *   `Object.setPrototypeOf({}, null)`, `Object.setPrototypeOf({ ... }, null)`,
 *   or a null-protoed class (`Object.setPrototypeOf(Cls.prototype, null)`).
 *   Default mode intentionally allows populated `{ __proto__: null, ... }`
 *   literals so it never conflicts with `vowen/options-null-proto` or
 *   `vowen/returned-object-null-proto`.
 */

import { makeBypassChecker } from '../../lib/comment/markers.mts'
import type { AstNode, RuleContext } from '../../lib/rule/types.mts'

function isNullLiteral(node: AstNode | null | undefined): boolean {
  return (
    node !== undefined &&
    node !== null &&
    node.type === 'Literal' &&
    node.value === null &&
    !('regex' in node)
  )
}

function isProtoKey(key: AstNode | null | undefined): boolean {
  return (
    key !== undefined &&
    key !== null &&
    ((key.type === 'Identifier' && key.name === '__proto__') ||
      (key.type === 'Literal' && key.value === '__proto__'))
  )
}

function isNullProtoProperty(property: AstNode | null | undefined): boolean {
  return (
    property !== undefined &&
    property !== null &&
    property.type === 'Property' &&
    !property.computed &&
    !property.shorthand &&
    !property.method &&
    isProtoKey(property.key) &&
    isNullLiteral(property.value)
  )
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Forbid slow V8 dictionary-mode null-prototype allocations (`Object.create(null)` and `{ __proto__: null }`).',
      category: 'Performance',
      recommended: true,
    },
    messages: {
      slowNullPrototype:
        'Avoid `Object.create(null)` and bare `{ __proto__: null }` because V8 keeps them in slow dictionary mode. Use `Object.setPrototypeOf({}, null)`, `Object.setPrototypeOf({ ... }, null)`, or a null-protoed class (`Object.setPrototypeOf(Cls.prototype, null)`).',
    },
    schema: [
      {
        type: 'object',
        properties: {
          strict: {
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
      'vowen/no-slow-null-prototype',
    )
    const firstOption = context.options?.[0] as
      | { strict?: boolean | undefined }
      | undefined
    const strict = firstOption?.strict === true

    return {
      ObjectExpression(node: AstNode<'ObjectExpression'>) {
        const properties = node.properties
        if (!Array.isArray(properties) || properties.length === 0) {
          return
        }
        // Default mode skips populated `{ __proto__: null, ... }` literals so
        // it never conflicts with `vowen/options-null-proto` or
        // `vowen/returned-object-null-proto`.
        if (!strict && properties.length > 1) {
          return
        }
        for (let i = 0, { length } = properties; i < length; i += 1) {
          if (isNullProtoProperty(properties[i])) {
            if (!hasBypassComment(node)) {
              context.report({
                node,
                messageId: 'slowNullPrototype',
              })
            }
            return
          }
        }
      },

      CallExpression(node: AstNode<'CallExpression'>) {
        const callee = node.callee
        if (
          callee?.type !== 'MemberExpression' ||
          callee.computed ||
          callee.object?.type !== 'Identifier' ||
          callee.object.name !== 'Object' ||
          callee.property?.type !== 'Identifier' ||
          callee.property.name !== 'create'
        ) {
          return
        }
        const args = node.arguments
        if (Array.isArray(args) && isNullLiteral(args[0])) {
          if (!hasBypassComment(node)) {
            context.report({
              node,
              messageId: 'slowNullPrototype',
            })
          }
        }
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
