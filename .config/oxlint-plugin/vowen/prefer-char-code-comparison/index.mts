import { isPluginSelfFile } from '../../lib/vowen/paths.mts'
import type {
  AstNode,
  RuleContext,
  RuleFixer,
  RuleScope,
} from '../../lib/rule/types.mts'

type SourceCode = RuleContext['sourceCode']

function stringBinding(node: AstNode<'Identifier'>, source: SourceCode) {
  for (
    let scope: RuleScope | null = source.getScope(node);
    scope;
    scope = scope.upper
  ) {
    const variable = scope.set.get(node.name)
    if (variable) {
      return variable
    }
  }
  return undefined
}

function stringReceiver(
  node: AstNode,
  source: SourceCode,
  seen = new Set<AstNode>(),
): boolean {
  if (seen.has(node)) {
    return false
  }
  seen.add(node)
  if (node.type === 'Literal') {
    return typeof node.value === 'string'
  }
  if (node.type === 'TemplateLiteral') {
    return true
  }
  if (node.type !== 'Identifier') {
    return false
  }
  const binding = stringBinding(node, source)
  if (
    !binding ||
    binding.defs.length !== 1 ||
    binding.references.some(reference => reference.isWrite() && !reference.init)
  ) {
    return false
  }
  const definition = binding.defs[0]!
  const identifier = definition.name
  if (
    identifier.type === 'Identifier' &&
    identifier.typeAnnotation?.typeAnnotation.type === 'TSStringKeyword'
  ) {
    return true
  }
  return stringInitializer(definition.node, source, seen)
}

function stringInitializer(
  declaration: AstNode,
  source: SourceCode,
  seen: Set<AstNode>,
): boolean {
  return (
    declaration.type === 'VariableDeclarator' &&
    declaration.init !== null &&
    declaration.parent?.type === 'VariableDeclaration' &&
    declaration.parent.kind === 'const' &&
    stringReceiver(declaration.init, source, seen)
  )
}

function indexedCharacter(node: AstNode, source: SourceCode): boolean {
  return (
    node.type === 'MemberExpression' &&
    node.computed &&
    !node.optional &&
    !(
      node.property.type === 'Literal' &&
      typeof node.property.value === 'string'
    ) &&
    stringReceiver(node.object, source)
  )
}

function characterAccess(
  node: AstNode,
  source: SourceCode,
): string | undefined {
  if (source.getCommentsInside(node).length !== 0) {
    return undefined
  }
  if (
    node.type === 'MemberExpression' &&
    node.computed &&
    !node.optional &&
    node.property.type === 'Literal' &&
    typeof node.property.value === 'number' &&
    Number.isInteger(node.property.value) &&
    stringReceiver(node.object, source)
  ) {
    return `${source.getText(node.object)}.charCodeAt(${source.getText(node.property)})`
  }
  return calledCharacter(node, source)
}

function calledCharacter(
  node: AstNode,
  source: SourceCode,
): string | undefined {
  if (
    node.type !== 'CallExpression' ||
    node.optional ||
    node.arguments.length > 1
  ) {
    return undefined
  }
  const member = node.callee
  if (
    member.type !== 'MemberExpression' ||
    member.computed ||
    member.optional ||
    member.property.type !== 'Identifier' ||
    member.property.name !== 'charAt' ||
    !stringReceiver(member.object, source) ||
    node.arguments[0]?.type === 'SpreadElement'
  ) {
    return undefined
  }
  const argument = node.arguments[0]
  let index = argument ? source.getText(argument) : ''
  if (argument?.type === 'SequenceExpression') {
    index = `(${index})`
  }
  return `${source.getText(member.object)}.charCodeAt(${index})`
}

function characterNumber(node: AstNode): string | undefined {
  if (
    node.type !== 'Literal' ||
    typeof node.value !== 'string' ||
    node.value.length !== 1
  ) {
    return undefined
  }
  const code = node.value.charCodeAt(0)
  if ((code >= 127 && code <= 159) || code === 8232 || code === 8233) {
    return `${code} /* '\\u${code.toString(16).padStart(4, '0')}' */`
  }
  const quoted =
    code === 39
      ? `"'"`
      : `'${JSON.stringify(node.value).slice(1, -1).replaceAll('\\"', '"')}'`
  return `${code} /* ${quoted} */`
}

const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Compare string characters with annotated character codes.',
      recommended: true,
    },
    fixable: 'code',
    schema: [],
    messages: {
      verifyIndex:
        'Use an annotated character code after verifying integer index semantics and preserving comments.',
      preferCharacterCode:
        'Use charCodeAt() and an annotated character code for this comparison.',
    },
  },
  create(context: RuleContext) {
    if (isPluginSelfFile(context)) {
      return {}
    }
    const source = context.sourceCode
    return {
      BinaryExpression(node: AstNode<'BinaryExpression'>) {
        if (node.operator !== '!==' && node.operator !== '===') {
          return
        }
        for (const [access, literal] of [
          [node.left, node.right],
          [node.right, node.left],
        ]) {
          if (!access || !literal) {
            continue
          }
          const replacement = characterAccess(access, source)
          const numeric = characterNumber(literal)
          if (numeric === undefined) {
            continue
          }
          if (replacement === undefined) {
            if (
              indexedCharacter(access, source) ||
              calledCharacter(access, source) !== undefined
            ) {
              context.report({ node, messageId: 'verifyIndex' })
              return
            }
            continue
          }
          context.report({
            node,
            messageId: 'preferCharacterCode',
            fix(fixer: RuleFixer) {
              return [
                fixer.replaceText(access, replacement),
                fixer.replaceText(literal, numeric),
              ]
            },
          })
          return
        }
      },
    }
  },
}

export default rule
