import { declaresDepZero } from '../../../../../scripts/vowen/lint/dep-zero.mts'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { isGeneratedPath } from '../../../../../scripts/vowen/constants/generated-globs.mts'
import {
  appendImportFixes,
  summarizeImportTarget,
} from '../../_shared/inject-import.mts'
import type { AstNode, RuleContext, RuleScope } from '../../lib/rule-types.mts'

type SourceCode = RuleContext['sourceCode']
type Variable = ReturnType<RuleScope['set']['get']>
const NO_ENV_FIX: null = null
const TOKEN_KEYS = new Set([
  'KEEL_API_KEY',
  'KEEL_API_TOKEN',
  'KEEL_SECURITY_API_KEY',
  'KEEL_SECURITY_API_TOKEN',
])

function envVariable(
  node: AstNode<'Identifier'>,
  source: SourceCode,
): Variable {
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

function isProcessImport(declaration: AstNode): boolean {
  const parent = declaration.parent
  return (
    parent?.type === 'ImportDeclaration' &&
    parent.importKind !== 'type' &&
    ['node:process', 'process'].includes(String(parent.source.value)) &&
    (declaration.type === 'ImportDefaultSpecifier' ||
      declaration.type === 'ImportNamespaceSpecifier' ||
      (declaration.type === 'ImportSpecifier' &&
        declaration.imported.type === 'Identifier' &&
        declaration.imported.name === 'default'))
  )
}

function isBuiltinProcess(
  node: AstNode,
  source: SourceCode,
  seen = new Set<AstNode>(),
): boolean {
  if (node.type !== 'Identifier' || seen.has(node)) {
    return false
  }
  seen.add(node)
  const variable = envVariable(node, source)
  if (!variable || variable.defs.length === 0) {
    return node.name === 'process'
  }
  if (variable.defs.length !== 1) {
    return false
  }
  const definition = variable.defs[0]!
  const declaration = definition.node
  if (definition.type === 'ImportBinding') {
    return isProcessImport(declaration)
  }
  return (
    declaration.type === 'VariableDeclarator' &&
    declaration.id.type === 'Identifier' &&
    declaration.parent?.type === 'VariableDeclaration' &&
    declaration.parent.kind === 'const' &&
    declaration.init !== null &&
    isBuiltinProcess(declaration.init, source, seen)
  )
}

function envProperty(node: AstNode<'MemberExpression'>): string | undefined {
  if (!node.computed && node.property.type === 'Identifier') {
    return node.property.name
  }
  return node.computed &&
    node.property.type === 'Literal' &&
    typeof node.property.value === 'string'
    ? node.property.value
    : undefined
}

function isEnvWrite(node: AstNode): boolean {
  let child = node
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.type === 'Property' && parent.computed && parent.key === child) {
      return false
    }
    if (parent.type === 'AssignmentPattern' && parent.right === child) {
      return false
    }
    if (parent.type === 'AssignmentExpression') {
      return parent.left === child
    }
    if (
      parent.type === 'UpdateExpression' ||
      (parent.type === 'UnaryExpression' && parent.operator === 'delete')
    ) {
      return true
    }
    if (
      (parent.type === 'ForInStatement' || parent.type === 'ForOfStatement') &&
      parent.left === child
    ) {
      return true
    }
    if (
      ![
        'ObjectPattern',
        'ArrayPattern',
        'Property',
        'RestElement',
        'AssignmentPattern',
        'TSAsExpression',
        'TSNonNullExpression',
      ].includes(parent.type)
    ) {
      return false
    }
    child = parent
  }
  return false
}

function envGetter(key: string | undefined): { name: string; module: string } {
  if (key === 'GH_TOKEN') {
    return {
      name: 'getGhToken',
      module: '@fleet/lib-stable/env/github',
    }
  }
  if (key === 'GITHUB_TOKEN') {
    return {
      name: 'getGithubToken',
      module: '@fleet/lib-stable/env/github',
    }
  }
  return {
    name: 'getEnvValue',
    module: '@fleet/lib-stable/env/rewire',
  }
}

function importedEnvGetter(
  node: AstNode,
  source: SourceCode,
  getter: { name: string; module: string },
): string | undefined {
  for (const statement of source.ast.body) {
    if (
      statement.type !== 'ImportDeclaration' ||
      statement.importKind === 'type' ||
      statement.source.value !== getter.module
    ) {
      continue
    }
    for (const specifier of statement.specifiers) {
      if (
        specifier.type !== 'ImportSpecifier' ||
        specifier.importKind === 'type' ||
        specifier.imported.type !== 'Identifier' ||
        specifier.imported.name !== getter.name
      ) {
        continue
      }
      for (
        let scope: RuleScope | null = source.getScope(node);
        scope;
        scope = scope.upper
      ) {
        const binding = scope.set.get(specifier.local.name)
        if (!binding) {
          continue
        }
        if (binding.defs.length === 1 && binding.defs[0]!.node === specifier) {
          return specifier.local.name
        }
        break
      }
    }
  }
  return undefined
}

function availableEnvName(source: SourceCode, base: string): string {
  const names = new Set<string>()
  const scopes = [source.getScope(source.ast)]
  while (scopes.length) {
    const scope = scopes.pop()!
    for (const name of scope.set.keys()) {
      names.add(name)
    }
    for (const reference of scope.through) {
      names.add(reference.identifier.name)
    }
    scopes.push(...scope.childScopes)
  }
  let name = base
  let suffix = 1
  while (names.has(name)) {
    name = `${base}${suffix++}`
  }
  return name
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Use Keel Lib string-preserving environment getters in scripts.',
      recommended: true,
    },
    fixable: 'code',
    schema: [],
    messages: {
      preferEnv:
        'Read environment values through Keel Lib environment helpers.',
    },
  },
  create(context: RuleContext) {
    const source = context.sourceCode
    const filename = normalizePath(context.filename)
    const scriptsIndex = filename.search(/(?:^|\/)scripts\//)
    const prefix = filename.slice(0, scriptsIndex)
    if (
      scriptsIndex < 0 ||
      prefix
        .split('/')
        .some(segment => segment === 'test' || segment === 'tests') ||
      /(?:^|\/)node_modules\//.test(filename) ||
      isGeneratedPath(filename) ||
      declaresDepZero(source.text)
    ) {
      return {}
    }
    const reads: Array<AstNode<'MemberExpression'>> = []
    const writes = new Set<string | undefined>()
    function reportRead(node: AstNode<'MemberExpression'>): void {
      const key = envProperty(node)
      const getter = envGetter(key)
      const existing = importedEnvGetter(node, source, getter)
      const local = existing ?? availableEnvName(source, getter.name)
      const argument =
        getter.name === 'getEnvValue'
          ? key === undefined
            ? source.getText(node.property)
            : `'${key.replaceAll('\\', '\\\\').replaceAll("'", "\\'").replaceAll('\n', '\\n').replaceAll('\r', '\\r')}'`
          : ''
      context.report({
        node,
        messageId: 'preferEnv',
        fix(fixer) {
          if (
            key === undefined ||
            writes.has(key) ||
            writes.has(undefined) ||
            filename.endsWith('.cjs') ||
            filename.endsWith('.cts') ||
            source.ast.sourceType !== 'module'
          ) {
            return NO_ENV_FIX
          }
          const fixes = [fixer.replaceText(node, `${local}(${argument})`)]
          if (existing) {
            return fixes
          }
          const binding =
            getter.name === local ? getter.name : `${getter.name} as ${local}`
          const statement = `import { ${binding} } from '${getter.module}';`
          const summary = summarizeImportTarget(
            source.ast,
            getter.name,
            local,
            getter.module,
          )
          summary.hasImport = false
          if (!summary.lastImport && source.text.startsWith('#!')) {
            const newline = source.text.indexOf('\n')
            fixes.push(
              fixer.insertTextAfterRange(
                [0, newline < 0 ? source.text.length : newline + 1],
                `${statement}\n`,
              ),
            )
          } else {
            fixes.push(
              ...appendImportFixes(
                summary,
                fixer,
                statement,
                undefined,
                binding,
              ),
            )
          }
          return fixes
        },
      })
    }
    return {
      MemberExpression(node: AstNode<'MemberExpression'>) {
        const environment = node.object
        if (
          environment.type !== 'MemberExpression' ||
          envProperty(environment) !== 'env' ||
          !isBuiltinProcess(environment.object, source)
        ) {
          return
        }
        const key = envProperty(node)
        if (key !== undefined && TOKEN_KEYS.has(key)) {
          return
        }
        if (isEnvWrite(node)) {
          writes.add(key)
        } else {
          reads.push(node)
        }
      },
      'Program:exit'() {
        for (let i = 0, { length } = reads; i < length; i += 1) {
          const node = reads[i]!
          reportRead(node)
        }
      },
    }
  },
}
export default rule
