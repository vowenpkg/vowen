/*
 * @file The one definition of "this const object is an enum". Two consumers
 *   read it and they must never disagree: the `vowen/const-enum-shape` rule,
 *   which reports a binding or key that breaks the shape, and any bundler pass
 *   that rewrites `ENUM.member` into the member's literal. A second, private
 *   copy of the predicate would let the linter bless an object the bundler then
 *   refuses to inline, or worse, the reverse.
 *
 *   The shape recognized here is deliberately narrow:
 *
 *   ```ts
 *   export const BIN_SHIM_FORMAT = {
 *     cmdShim: 'cmd-shim',
 *     installer: 'installer',
 *   } as const
 *   ```
 *
 *   Narrow because the alternative is flagging ordinary config objects. A
 *   value that is not a string or number literal — a function, an array, a
 *   nested object, a negated number like `-1` — takes the whole declaration out
 *   of scope. That leaves a false NEGATIVE on a hand-written `-1` member, which
 *   costs nothing, rather than a false positive on every options bag in the
 *   vowen, which costs a bypass marker per file.
 */

import type { AstNode } from './rule/types.mts'

export interface ConstEnumMember {
  readonly key: string
  readonly keyNode: AstNode
  readonly valueNode: AstNode<'Literal'>
}

export interface ConstEnumDeclaration {
  readonly idNode: AstNode<'Identifier'>
  readonly isExported: boolean
  readonly members: readonly ConstEnumMember[]
  readonly name: string
  readonly objectNode: AstNode<'ObjectExpression'>
}

/**
 * The `ObjectExpression` inside an `x as const` assertion, or undefined when
 * the node is any other expression. `as const` is the load-bearing token: it is
 * what freezes the member types into literals, and it erases under Node's type
 * stripping, which `enum` does not.
 */
export function asConstObjectOf(
  node: AstNode | null | undefined,
): AstNode<'ObjectExpression'> | undefined {
  if (node?.type !== 'TSAsExpression') {
    return undefined
  }
  const annotation = node.typeAnnotation
  if (
    annotation?.type !== 'TSTypeReference' ||
    annotation.typeName.type !== 'Identifier' ||
    annotation.typeName?.name !== 'const'
  ) {
    return undefined
  }
  const inner = node.expression
  return inner?.type === 'ObjectExpression' ? inner : undefined
}

/**
 * The name a property key states, or undefined when the property is computed,
 * is a spread, or carries any key literal other than a string. A numeric key
 * reads as an index rather than a member name.
 */
export function constEnumKeyOf(property: AstNode): string | undefined {
  if (property?.type !== 'Property' || property.computed) {
    return undefined
  }
  const keyNode = property.key
  if (keyNode?.type === 'Identifier') {
    return keyNode.name
  }
  return keyNode?.type === 'Literal' && typeof keyNode.value === 'string'
    ? keyNode.value
    : undefined
}

/**
 * One member, or undefined when the property disqualifies the whole object.
 */
export function constEnumMemberOf(
  property: AstNode,
): ConstEnumMember | undefined {
  if (property.type !== 'Property') {
    return undefined
  }
  const key = constEnumKeyOf(property)
  if (key === undefined) {
    return undefined
  }
  const valueNode = property.value
  if (valueNode?.type !== 'Literal') {
    return undefined
  }
  const literal = valueNode.value
  if (typeof literal !== 'string' && typeof literal !== 'number') {
    return undefined
  }
  return { key, keyNode: property.key, valueNode }
}

/**
 * Every member of an object literal, or undefined when any property
 * disqualifies the object from being an enum. Computed keys, spreads and
 * non-literal values all disqualify it; so does an empty object, which names
 * nothing.
 */
export function constEnumMembersOf(
  objectNode: AstNode,
): ConstEnumMember[] | undefined {
  const properties =
    objectNode.type === 'ObjectExpression' &&
    Array.isArray(objectNode.properties)
      ? objectNode.properties
      : []
  const members: ConstEnumMember[] = []
  for (let i = 0, { length } = properties; i < length; i += 1) {
    const member = constEnumMemberOf(properties[i]!)
    if (!member) {
      return undefined
    }
    members.push(member)
  }
  return members.length > 0 ? members : undefined
}

/**
 * The const enum a module-scope statement declares, or undefined when the
 * statement declares anything else. Pass a `Program.body` entry: an
 * `export const` wrapper is unwrapped here and recorded in `isExported`, which
 * a bundler pass reads to leave an externally-visible enum alone.
 */
export function constEnumDeclarationOf(
  statement: AstNode,
): ConstEnumDeclaration | undefined {
  const isExported = statement?.type === 'ExportNamedDeclaration'
  const declaration = isExported ? statement.declaration : statement
  if (
    declaration?.type !== 'VariableDeclaration' ||
    declaration.kind !== 'const'
  ) {
    return undefined
  }
  const declarators = Array.isArray(declaration.declarations)
    ? declaration.declarations
    : []
  if (declarators.length !== 1) {
    return undefined
  }
  const declarator = declarators[0]
  const idNode = declarator?.id
  if (!declarator || idNode?.type !== 'Identifier') {
    return undefined
  }
  const objectNode = asConstObjectOf(declarator.init)
  if (!objectNode) {
    return undefined
  }
  const members = constEnumMembersOf(objectNode)
  if (!members) {
    return undefined
  }
  return { idNode, isExported, members, name: idNode.name, objectNode }
}
