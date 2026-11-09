import { normalizePath } from '../../../../../scripts/vowen/paths/normalize.mts'

import type { AstNode, RuleContext } from '../../lib/rule-types.mts'
import { preferLibHelperMessage } from '../../lib/vowen-lib-messages.mts'

export function isGlobalIdentifier(
  node: AstNode,
  sourceCode: RuleContext['sourceCode'],
): boolean {
  if (node.type !== 'Identifier' || !sourceCode.getScope) {
    return false
  }
  for (
    let scope: ReturnType<typeof sourceCode.getScope> | null =
      sourceCode.getScope(node);
    scope;
    scope = scope.upper
  ) {
    const variable = scope.set.get(node.name)
    if (variable) {
      return variable.defs.length === 0
    }
  }
  return true
}

export function hasLiteralIndent(node: AstNode | undefined): boolean {
  if (node?.type !== 'Literal') {
    return false
  }
  return (
    (typeof node.value === 'number' && node.value >= 1) ||
    (typeof node.value === 'string' && node.value.length > 0)
  )
}

export function isNativeStringify(
  callee: AstNode,
  sourceCode: RuleContext['sourceCode'],
): boolean {
  return (
    callee.type === 'MemberExpression' &&
    !callee.optional &&
    callee.object.type === 'Identifier' &&
    callee.object.name === 'JSON' &&
    (callee.computed
      ? callee.property.type === 'Literal' &&
        callee.property.value === 'stringify'
      : callee.property?.name === 'stringify') &&
    isGlobalIdentifier(callee.object, sourceCode)
  )
}

export function hasNoReplacer(
  replacer: AstNode,
  sourceCode: RuleContext['sourceCode'],
): boolean {
  return (
    (replacer.type === 'Literal' && replacer.value === null) ||
    (replacer.type === 'Identifier' &&
      replacer.name === 'undefined' &&
      isGlobalIdentifier(replacer, sourceCode)) ||
    (replacer.type === 'UnaryExpression' &&
      replacer.operator === 'void' &&
      replacer.argument?.type === 'Literal' &&
      replacer.argument.value === 0)
  )
}

export function hasObjectValue(
  node: AstNode,
  sourceCode: RuleContext['sourceCode'],
): boolean {
  if (node.type === 'ObjectExpression') {
    return true
  }
  if (node.type !== 'Identifier' || !sourceCode.getScope) {
    return false
  }
  for (
    let scope: ReturnType<typeof sourceCode.getScope> | null =
      sourceCode.getScope(node);
    scope;
    scope = scope.upper
  ) {
    const variable = scope.set.get(node.name)
    if (!variable) {
      continue
    }
    if (variable.defs.length !== 1) {
      return false
    }
    const declaration = variable.defs[0]!.node
    return (
      declaration.type === 'VariableDeclarator' &&
      declaration.parent?.type === 'VariableDeclaration' &&
      declaration.parent.kind === 'const' &&
      !declaration.id.typeAnnotation &&
      declaration.init?.type === 'ObjectExpression'
    )
  }
  return false
}

export function hasAppendedLineFeed(node: AstNode): boolean {
  const { parent } = node
  if (parent?.type === 'TemplateLiteral') {
    return (
      parent.expressions.length === 1 &&
      parent.expressions[0] === node &&
      parent.quasis[0]?.value.cooked === '' &&
      parent.quasis[1]?.value.cooked === '\n'
    )
  }
  return (
    parent?.type === 'BinaryExpression' &&
    parent.operator === '+' &&
    parent.left === node &&
    parent.right.type === 'Literal' &&
    parent.right.value === '\n'
  )
}

const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Use the library JSON formatter for formatted object reports.',
      recommended: true,
    },
    messages: {
      preferFormatter: `${preferLibHelperMessage({
        helpers: '`stringifyWithFormatting`',
        saw: 'JSON formatting with explicit indentation',
        subpath: 'json/format',
      })} Use getDefaultFormatting() for two spaces and LF, or pass the required indent and newline. Replace the appended LF together with the call; the formatter supplies that newline.`,
    },
    schema: [],
  },
  create(context: RuleContext) {
    const filename = normalizePath(context.getFilename?.() ?? '')
    if (
      filename.includes('/.claude/hooks/') ||
      filename.includes('/src/json/')
    ) {
      return {}
    }
    const sourceCode = context.sourceCode ?? context.getSourceCode()
    return {
      CallExpression(node: AstNode<'CallExpression'>) {
        const { callee, arguments: args } = node
        if (
          !isNativeStringify(callee, sourceCode) ||
          node.optional ||
          args.length !== 3 ||
          !hasLiteralIndent(args[2]) ||
          !hasObjectValue(args[0]!, sourceCode) ||
          !hasAppendedLineFeed(node)
        ) {
          return
        }
        if (hasNoReplacer(args[1]!, sourceCode)) {
          context.report({ node, messageId: 'preferFormatter' })
        }
      },
    }
  },
}

export default rule
