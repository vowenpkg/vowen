import { getAstChildren } from '../../lib/ast-children.mts'
import type {
  AstNode,
  RuleContext,
  RuleFix,
  RuleFixer,
} from '../../lib/rule/types.mts'
import { vowenSourceSpecifier } from '../../_shared/inject-import.mts'

const LOGGER_HOIST_LINE = 'const logger = getScriptLogger()'

function isLoggerCall(node: AstNode, names: ReadonlySet<string>): boolean {
  return (
    node.type === 'CallExpression' &&
    node.callee.type === 'Identifier' &&
    names.has(node.callee.name)
  )
}

function isModuleLogger(
  declarator: AstNode,
): declarator is AstNode<'VariableDeclarator'> {
  if (
    declarator?.type !== 'VariableDeclarator' ||
    declarator.id.type !== 'Identifier' ||
    declarator.id.name !== 'logger'
  ) {
    return false
  }
  const declaration = declarator.parent
  if (
    declaration?.type !== 'VariableDeclaration' ||
    declaration.kind !== 'const'
  ) {
    return false
  }
  const owner = declaration.parent
  return (
    owner?.type === 'Program' ||
    (owner?.type === 'ExportNamedDeclaration' &&
      owner.parent?.type === 'Program')
  )
}

function isCanonicalBinding(call: AstNode | null | undefined): boolean {
  if (
    !call ||
    call.type !== 'CallExpression' ||
    call.callee.type !== 'Identifier'
  ) {
    return false
  }
  return (
    call.callee.name === 'getScriptLogger' &&
    !call.optional &&
    call.arguments.length === 0 &&
    isModuleLogger(call.parent) &&
    call.parent.init === call
  )
}

function isNamedIdentifier(
  node: AstNode | null | undefined,
  name: string,
): boolean {
  return node?.type === 'Identifier' && node.name === name
}

function isLazyCacheGuard(guard: AstNode, name: string): boolean {
  if (guard.type !== 'IfStatement') {
    return false
  }
  const test = guard?.test
  return (
    guard?.type === 'IfStatement' &&
    !guard.alternate &&
    test?.type === 'BinaryExpression' &&
    test.operator === '===' &&
    isNamedIdentifier(test.left, name) &&
    isNamedIdentifier(test.right, 'undefined')
  )
}

function isLazyCacheAssignment(call: AstNode<'CallExpression'>): boolean {
  const assignment = call.parent
  const statement = assignment?.parent
  const block = statement?.parent
  return (
    !call.optional &&
    call.arguments.length === 0 &&
    assignment?.type === 'AssignmentExpression' &&
    assignment.operator === '=' &&
    assignment.right === call &&
    assignment.left.type === 'Identifier' &&
    statement?.type === 'ExpressionStatement' &&
    block?.type === 'BlockStatement' &&
    block.body.length === 1
  )
}

function isLazyGetterBody(guard: AstNode, name: string): boolean {
  const body = guard.parent
  return (
    isLazyCacheGuard(guard, name) &&
    body?.type === 'BlockStatement' &&
    body.body.length === 2 &&
    body.body[0] === guard &&
    body.body[1]!.type === 'ReturnStatement' &&
    isNamedIdentifier(body.body[1]!.argument, name)
  )
}

function isModuleLoggerGetter(
  getter: AstNode | null | undefined,
): getter is AstNode<'FunctionDeclaration'> {
  return (
    getter?.type === 'FunctionDeclaration' &&
    isNamedIdentifier(getter.id, 'logger') &&
    getter.params.length === 0 &&
    !getter.async &&
    !getter.generator &&
    getter.parent?.type === 'Program'
  )
}

function isLazyModuleLogger(call: AstNode<'CallExpression'>): boolean {
  if (!isLazyCacheAssignment(call)) {
    return false
  }
  const assignment = call.parent
  if (
    assignment.type !== 'AssignmentExpression' ||
    assignment.left.type !== 'Identifier'
  ) {
    return false
  }
  const name = assignment.left.name
  const guard = assignment.parent?.parent?.parent
  if (!guard) {
    return false
  }
  const getter = guard.parent?.parent
  if (!isLazyGetterBody(guard, name) || !isModuleLoggerGetter(getter)) {
    return false
  }
  if (getter.parent.type !== 'Program') {
    return false
  }
  return getter.parent.body.some(
    entry =>
      entry.type === 'VariableDeclaration' &&
      entry.kind === 'let' &&
      entry.declarations.some(
        declaration =>
          isNamedIdentifier(declaration.id, name) && declaration.init === null,
      ),
  )
}

function patternNames(node: AstNode | null | undefined): string[] {
  if (!node) {
    return []
  }
  if (node.type === 'Identifier') {
    return [node.name]
  }
  if (node.type === 'RestElement') {
    return patternNames(node.argument)
  }
  if (node.type === 'AssignmentPattern') {
    return patternNames(node.left)
  }
  if (node.type === 'ArrayPattern') {
    return node.elements.flatMap(patternNames)
  }
  if (node.type === 'ObjectPattern') {
    return node.properties.flatMap(property =>
      patternNames(
        property.type === 'RestElement' ? property.argument : property.value,
      ),
    )
  }
  return []
}

function bindingNames(node: AstNode): string[] {
  if (node.type === 'ClassDeclaration' || node.type === 'VariableDeclarator') {
    return patternNames(node.id)
  }
  if (
    node.type === 'ArrowFunctionExpression' ||
    node.type === 'FunctionDeclaration' ||
    node.type === 'FunctionExpression'
  ) {
    return [
      ...patternNames('id' in node ? node.id : undefined),
      ...node.params.flatMap(patternNames),
    ]
  }
  if (node.type === 'CatchClause') {
    return patternNames(node.param)
  }
  if (
    node.type === 'ImportDefaultSpecifier' ||
    node.type === 'ImportNamespaceSpecifier' ||
    node.type === 'ImportSpecifier'
  ) {
    return patternNames(node.local)
  }
  return []
}

function collectBindings(
  program: AstNode,
  sourceCode: RuleContext['sourceCode'],
): AstNode[] {
  const bindings: AstNode[] = []
  const visited = new WeakSet<object>()
  function visit(node: AstNode): void {
    if (!node || typeof node !== 'object' || visited.has(node)) {
      return
    }
    visited.add(node)
    if (bindingNames(node).length > 0) {
      bindings.push(node)
    }
    for (const child of getAstChildren(node, sourceCode)) {
      visit(child)
    }
  }
  visit(program)
  return bindings
}

function importNames(program: AstNode<'Program'>): Set<string> {
  const names = new Set(['getScriptLogger'])
  for (const statement of program.body) {
    if (
      statement.type !== 'ImportDeclaration' ||
      statement.importKind === 'type'
    ) {
      continue
    }
    for (const specifier of statement.specifiers) {
      if (
        specifier.type === 'ImportSpecifier' &&
        specifier.imported.type === 'Identifier' &&
        specifier.imported.name === 'getScriptLogger' &&
        specifier.importKind !== 'type'
      ) {
        names.add(specifier.local.name)
      }
    }
  }
  return names
}

function insertionPoint(program: AstNode<'Program'>, text: string): number {
  const imports = program.body.filter(
    statement => statement.type === 'ImportDeclaration',
  )
  if (imports.length > 0) {
    return imports.at(-1)!.range[1]
  }
  let offset = text.startsWith('#!') ? text.indexOf('\n') + 1 : 0
  for (const statement of program.body) {
    if (
      statement.type !== 'ExpressionStatement' ||
      !('directive' in statement) ||
      typeof statement.directive !== 'string'
    ) {
      break
    }
    offset = statement.range[1]
  }
  return offset
}

function buildLoggerFix(
  call: AstNode<'CallExpression'>,
  context: RuleContext,
): ((fixer: RuleFixer) => RuleFix[]) | undefined {
  const module = vowenSourceSpecifier(
    context.filename ?? context.getFilename?.() ?? '',
    '.vowen/scripts/process/script-output.mts',
  )
  const loggerImportLine = `import { getScriptLogger } from '${module}'`
  if (
    call.callee.type !== 'Identifier' ||
    call.callee.name !== 'getScriptLogger' ||
    call.arguments.length !== 0
  ) {
    return undefined
  }
  const source = context.sourceCode ?? context.getSourceCode()
  const bindings = collectBindings(source.ast, source)
  const loggers = bindings.filter(node => bindingNames(node).includes('logger'))
  const binding = loggers.length === 1 ? loggers[0] : undefined
  const canonical =
    binding?.type === 'VariableDeclarator' && isCanonicalBinding(binding.init)
      ? binding
      : undefined
  if (loggers.length > 0 && !canonical) {
    return undefined
  }
  const helpers = bindings.filter(node =>
    bindingNames(node).includes('getScriptLogger'),
  )
  if (
    helpers.some(
      node =>
        node.type !== 'ImportSpecifier' ||
        node.imported.type !== 'Identifier' ||
        node.imported.name !== 'getScriptLogger' ||
        node.importKind === 'type' ||
        (node.parent.type === 'ImportDeclaration' &&
          node.parent.importKind === 'type'),
    )
  ) {
    return undefined
  }
  const offset = insertionPoint(source.ast, source.text)
  if (call.range[0] < (canonical?.range[1] ?? offset)) {
    return undefined
  }
  return (fixer: RuleFixer) => {
    const fixes = [fixer.replaceText(call, 'logger')]
    if (!canonical) {
      const importLine = helpers.length > 0 ? '' : `${loggerImportLine}\n\n`
      const suffix = source.text.startsWith('\n\n', offset)
        ? ''
        : source.text[offset] === '\n'
          ? '\n'
          : '\n\n'
      fixes.push(
        fixer.insertTextAfterRange(
          [offset, offset],
          `${offset > 0 && source.text[offset - 1] !== '\n' ? '\n\n' : ''}${importLine}${LOGGER_HOIST_LINE}${suffix}`,
        ),
      )
    }
    return fixes
  }
}

function reportLoggerCalls(
  calls: Array<AstNode<'CallExpression'>>,
  context: RuleContext,
): void {
  const fixers = calls.map(call => buildLoggerFix(call, context))
  const firstFix = fixers.findIndex(fixer => fixer !== undefined)
  for (let index = 0, { length } = calls; index < length; index += 1) {
    context.report({
      node: calls[index]!,
      messageId: 'inline',
      ...(index === firstFix
        ? {
            fix: (fixer: RuleFixer) => {
              const operations: RuleFix[] = []
              let insertion: RuleFix | undefined
              for (
                let i = 0, { length: fixerCount } = fixers;
                i < fixerCount;
                i += 1
              ) {
                const build = fixers[i]!
                if (!build) {
                  continue
                }
                const fixes = build(fixer)
                operations.push(fixes[0]!)
                insertion ??= fixes[1]
              }
              if (insertion !== undefined) {
                operations.push(insertion)
              }
              return operations
            },
          }
        : {}),
    })
  }
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Bind getScriptLogger() to a module const named logger after imports.',
      recommended: true,
    },
    fixable: 'code',
    messages: {
      inline:
        'Use `const logger = getScriptLogger()` after all ES imports, then access `logger`.',
    },
    schema: [],
  },
  create(context: RuleContext) {
    const source = context.sourceCode ?? context.getSourceCode()
    const names = importNames(source.ast)
    const calls: Array<AstNode<'CallExpression'>> = []
    return {
      CallExpression(node: AstNode<'CallExpression'>) {
        if (
          !isLoggerCall(node, names) ||
          isCanonicalBinding(node) ||
          isLazyModuleLogger(node)
        ) {
          return
        }
        calls.push(node)
      },
      'Program:exit'() {
        reportLoggerCalls(calls, context)
      },
    }
  },
}

// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
