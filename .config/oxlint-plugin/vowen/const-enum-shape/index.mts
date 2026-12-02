/**
 * @file A constant-object enum has one shape: a SCREAMING_SNAKE_CASE binding,
 *   camelCase members, in alphanumeric order.
 *   TypeScript's `enum` keyword is unavailable to the vowen — Node strips
 *   types rather than compiling them, and `enum` is not erasable syntax. The
 *   replacement is a frozen const object plus a union derived with
 *   `keyof typeof`, both of which erase cleanly.
 *   Left unspelled, each one drifts: a camelCase binding reads as a mutable
 *   value, a SCREAMING member reads as a second constant, and an unordered
 *   body hides duplicate members during review.
 *   This rule REPORTS ONLY and is deliberately not `fixable: 'code'`. Two of
 *   its three findings are renames, which have to move every reference the
 *   fixer cannot see; a fixer that silently repaired the third would imply
 *   `--fix` had cleared the file.
 */

import { makeBypassChecker } from '../../lib/comment/markers.mts'
import { stringComparator } from '../../lib/comparators.mts'

import type { AstNode, RuleContext } from '../../lib/rule/types.mts'

/**
 * A camelCase member name: a lowercase head, then letters and digits.
 */
const CAMEL_CASE_RE = /^[a-z][a-zA-Z0-9]*$/

/**
 * A key that can be written as `ENUM.member`.
 *
 * A key that fails this — `'linux-x64'`, `'pnpm-darwin-arm64.tar.gz'` — is
 * reachable only as `TABLE['key']`, which means the object is a lookup table
 * keyed by an EXTERNAL identifier, not an enum. Its keys are dictated by
 * Node's `${platform}-${arch}` or by a vendor's asset names, so renaming them
 * would break the lookup.
 */
const MEMBER_SHAPED_KEY_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/

/**
 * A SCREAMING_SNAKE_CASE binding: uppercase runs joined by single underscores.
 */
const SCREAMING_SNAKE_CASE_RE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/

/**
 * One member of a const enum: its key, and the node to report against.
 */
export type ConstEnumMember = {
  key: string
  node: AstNode
}

/**
 * A const enum's binding identifier and its members, in source order.
 */
export type ConstEnumDeclaration = {
  id: AstNode
  members: ConstEnumMember[]
  name: string
}

/**
 * The members of an object literal, or undefined when any property disqualifies
 * it from being an enum.
 *
 * A spread, a computed key, a getter, or a non-literal value all mean the
 * object is carrying behavior or structure rather than naming constants, so it
 * is ordinary data and out of scope.
 */
export function constEnumMembersOf(
  objectNode: AstNode,
): ConstEnumMember[] | undefined {
  if (objectNode.type !== 'ObjectExpression') {
    return undefined
  }
  const properties = objectNode.properties
  if (!Array.isArray(properties) || properties.length === 0) {
    return undefined
  }
  const members: ConstEnumMember[] = []
  for (const property of properties) {
    if (
      property.type !== 'Property' ||
      property.computed ||
      property.kind !== 'init'
    ) {
      return undefined
    }
    const key = memberKeyOf(property.key)
    // One non-identifier key makes the WHOLE object a lookup table.
    if (key === undefined || !MEMBER_SHAPED_KEY_RE.test(key)) {
      return undefined
    }
    const { value } = property
    if (value?.type !== 'Literal') {
      return undefined
    }
    const literal = value.value
    if (typeof literal !== 'string' && typeof literal !== 'number') {
      return undefined
    }
    members.push({ key, node: property.key })
  }
  return members
}

/**
 * The const-enum declaration a top-level statement holds, or undefined.
 *
 * Recognized shape: `const NAME = { ... } as const`, exported or not. The
 * `as const` is the opt-in marker — without it the object is mutable and its
 * values widen to `string`, which is not an enum.
 */
export function constEnumDeclarationOf(
  statement: AstNode,
): ConstEnumDeclaration | undefined {
  const declaration =
    statement.type === 'ExportNamedDeclaration'
      ? statement.declaration
      : statement
  if (
    declaration?.type !== 'VariableDeclaration' ||
    declaration.kind !== 'const'
  ) {
    return undefined
  }
  const declarators = declaration.declarations
  if (!Array.isArray(declarators) || declarators.length !== 1) {
    return undefined
  }
  const declarator = declarators[0]
  const id = declarator?.id
  if (id?.type !== 'Identifier' || typeof id.name !== 'string') {
    return undefined
  }
  const objectNode = constAssertedObjectOf(declarator?.init)
  if (!objectNode) {
    return undefined
  }
  const members = constEnumMembersOf(objectNode)
  if (!members) {
    return undefined
  }
  return { id, members, name: id.name }
}

/**
 * The object literal behind an `as const` assertion, or undefined when the
 * initializer is anything else.
 */
export function constAssertedObjectOf(
  initNode: AstNode | null | undefined,
): AstNode | undefined {
  if (initNode?.type !== 'TSAsExpression') {
    return undefined
  }
  const annotation = initNode.typeAnnotation
  if (
    annotation?.type !== 'TSTypeReference' ||
    annotation.typeName?.type !== 'Identifier' ||
    annotation.typeName.name !== 'const'
  ) {
    return undefined
  }
  return initNode.expression?.type === 'ObjectExpression'
    ? initNode.expression
    : undefined
}

/**
 * Whether a member name is camelCase.
 */
export function isCamelCaseMemberName(name: string): boolean {
  return CAMEL_CASE_RE.test(name)
}

/**
 * Whether a binding name is SCREAMING_SNAKE_CASE.
 */
export function isScreamingSnakeBindingName(name: string): boolean {
  return SCREAMING_SNAKE_CASE_RE.test(name)
}

/**
 * The property key's name, or undefined when the key is not a plain
 * identifier or string.
 */
export function memberKeyOf(keyNode: AstNode | undefined): string | undefined {
  if (keyNode?.type === 'Identifier' && typeof keyNode.name === 'string') {
    return keyNode.name
  }
  if (keyNode?.type === 'Literal' && typeof keyNode.value === 'string') {
    return keyNode.value
  }
  return undefined
}

/**
 * The members that sort before the member immediately preceding them.
 *
 * Reported per offending member rather than once per object, so the editor
 * marks the line the author has to move.
 */
export function unorderedMembersOf(
  members: ConstEnumMember[],
): ConstEnumMember[] {
  const unordered: ConstEnumMember[] = []
  for (let i = 1; i < members.length; i += 1) {
    const previous = members[i - 1]
    const current = members[i]
    if (
      previous &&
      current &&
      stringComparator(previous.key, current.key) > 0
    ) {
      unordered.push(current)
    }
  }
  return unordered
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'A const-object enum uses a SCREAMING_SNAKE_CASE binding, camelCase members, in alphanumeric order.',
      category: 'Stylistic Issues',
      recommended: true,
    },
    messages: {
      bindingCase:
        'Const enum binding is not SCREAMING_SNAKE_CASE. A camelCase or PascalCase binding reads as a mutable value; rename it, for example `BIN_SHIM_FORMAT`.',
      memberCase:
        'Const enum member is not camelCase. A SCREAMING member reads as a second constant and a quoted kebab key cannot be written as `ENUM.member`; rename it, for example `npmCli`.',
      memberOrder:
        'Const enum member is out of alphanumeric order. Move it above the member it sorts before, so a duplicate or a missing member is visible in review.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    const hasBypassComment = makeBypassChecker(context, 'const-enum-shape')

    return {
      // Walked from Program so only TOP-LEVEL declarations are in scope: a
      // const object inside a function is a local lookup table, not an enum.
      Program(node: AstNode<'Program'>) {
        const body = node.body
        if (!Array.isArray(body)) {
          return
        }
        for (const statement of body) {
          const declaration = constEnumDeclarationOf(statement)
          if (!declaration || hasBypassComment(declaration.id)) {
            continue
          }
          if (!isScreamingSnakeBindingName(declaration.name)) {
            context.report({ node: declaration.id, messageId: 'bindingCase' })
          }
          for (const member of declaration.members) {
            if (!isCamelCaseMemberName(member.key)) {
              context.report({ node: member.node, messageId: 'memberCase' })
            }
          }
          for (const member of unorderedMembersOf(declaration.members)) {
            context.report({ node: member.node, messageId: 'memberOrder' })
          }
        }
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
