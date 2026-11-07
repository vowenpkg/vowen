import path from 'node:path'
import { parseSync } from 'rolldown/utils'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { isNeverGated } from '../lint/format-scope.mts'

export interface PathLayoutFinding {
  file: string
  code:
    | 'nested-path-directory'
    | 'unknown-path-domain'
    | 'unknown-path-classification'
  expected: string
}

interface SyntaxNode {
  [key: string]: unknown
  type?: string | undefined
  name?: string | undefined
  value?: unknown
  declaration?: SyntaxNode | undefined
  declarations?: SyntaxNode[] | undefined
  id?: SyntaxNode | undefined
  init?: SyntaxNode | undefined
  body?: SyntaxNode | undefined
  callee?: SyntaxNode | undefined
  object?: SyntaxNode | undefined
  property?: SyntaxNode | undefined
  source?: SyntaxNode | undefined
  specifiers?: SyntaxNode[] | undefined
  imported?: SyntaxNode | undefined
  local?: SyntaxNode | undefined
  argument?: SyntaxNode | undefined
  arguments?: SyntaxNode[] | undefined
  consequent?: SyntaxNode | undefined
  alternate?: SyntaxNode | undefined
  expression?: SyntaxNode | undefined
  properties?: SyntaxNode[] | undefined
  left?: SyntaxNode | undefined
  right?: SyntaxNode | undefined
}

function isNode(value: unknown): value is SyntaxNode {
  return value !== null && typeof value === 'object'
}

function containsNode(
  value: unknown,
  predicate: (node: SyntaxNode) => boolean,
): boolean {
  if (value === null || typeof value !== 'object') {
    return false
  }
  const node = value as SyntaxNode
  if (predicate(node)) return true
  return Object.values(node).some(child =>
    Array.isArray(child)
      ? child.some(item => containsNode(item, predicate))
      : containsNode(child, predicate),
  )
}

function memberName(node: SyntaxNode | undefined): string | undefined {
  if (node?.type !== 'MemberExpression') return undefined
  if (node.property?.type === 'Identifier') return node.property.name
  if (node.property?.type === 'StringLiteral') {
    return String(node.property.value ?? '')
  }
  return undefined
}

function hasPathDefinition(source: string, file: string): boolean | undefined {
  const parsed = parseSync(file, source)
  if (parsed.errors.length) {
    return undefined
  }
  const program = parsed.program as unknown as SyntaxNode
  const body = program['body']
  if (!Array.isArray(body)) {
    return undefined
  }
  const pathNamespaces = new Set<string>()
  const pathMethods = new Set<string>()
  const canonicalFactories = new Set<string>()
  const functionNodes = new Map<string, SyntaxNode>()
  const constantNodes = new Map<string, SyntaxNode>()
  for (const statementValue of body) {
    const statement = statementValue as SyntaxNode
    if (statement.type === 'ImportDeclaration') {
      const moduleName = String(statement.source?.value ?? '')
      for (const specifier of statement.specifiers ?? []) {
        const localName = specifier.local?.name ?? ''
        if (moduleName === 'node:path') {
          if (
            specifier.type === 'ImportNamespaceSpecifier' ||
            specifier.type === 'ImportDefaultSpecifier'
          ) {
            pathNamespaces.add(localName)
          } else if (
            specifier.imported?.name === 'join' ||
            specifier.imported?.name === 'resolve'
          ) {
            pathMethods.add(localName)
          }
        } else if (
          /(?:^|\/)paths(?:\/|$)/u.test(moduleName) &&
          /(?:Path|Paths|Dir|Directory|Root)$/u.test(
            specifier.imported?.name ?? '',
          )
        ) {
          canonicalFactories.add(localName)
        }
      }
    }
    const declaration =
      statement.type === 'ExportNamedDeclaration'
        ? statement.declaration
        : statement
    if (declaration?.type === 'FunctionDeclaration') {
      const name = declaration.id?.name ?? ''
      if (name) functionNodes.set(name, declaration)
    }
    if (declaration?.type === 'VariableDeclaration') {
      for (const variable of declaration.declarations ?? []) {
        const name =
          variable.id?.type === 'Identifier' ? (variable.id.name ?? '') : ''
        if (name) constantNodes.set(name, variable.init ?? {})
      }
    }
  }
  const exportNames = new Set<string>()
  for (const statementValue of body) {
    const statement = statementValue as SyntaxNode
    if (statement.type !== 'ExportNamedDeclaration') continue
    const declaration = statement.declaration
    if (declaration?.type === 'FunctionDeclaration') {
      exportNames.add(declaration.id?.name ?? '')
    } else if (declaration?.type === 'VariableDeclaration') {
      for (const variable of declaration.declarations ?? []) {
        if (variable.id?.type === 'Identifier') {
          exportNames.add(variable.id.name ?? '')
        }
      }
    }
  }
  function hasLoopOrFilesystemProbe(node: SyntaxNode): boolean {
    return containsNode(
      node,
      child =>
        [
          'ForStatement',
          'ForOfStatement',
          'ForInStatement',
          'WhileStatement',
          'DoWhileStatement',
        ].includes(child.type ?? '') ||
        (child.type === 'CallExpression' &&
          [
            'existsSync',
            'lstatSync',
            'statSync',
            'accessSync',
            'readFileSync',
          ].includes(
            child.callee?.type === 'Identifier'
              ? (child.callee.name ?? '')
              : (memberName(child.callee) ?? ''),
          )),
    )
  }
  function pathExpression(
    node: SyntaxNode | undefined,
    locals: Set<string>,
  ): boolean {
    if (!node) return false
    if (node.type === 'Identifier') {
      return (
        locals.has(node.name ?? '') || canonicalFactories.has(node.name ?? '')
      )
    }
    if (node.type === 'CallExpression') {
      const callee = node.callee
      const importedPathCall =
        pathMethods.has(callee?.name ?? '') ||
        (callee?.type === 'MemberExpression' &&
          pathNamespaces.has(callee.object?.name ?? '') &&
          ['join', 'resolve'].includes(memberName(callee) ?? ''))
      const localPathCall =
        callee?.type === 'Identifier' && locals.has(callee.name ?? '')
      const canonicalPathCall =
        callee?.type === 'Identifier' &&
        canonicalFactories.has(callee.name ?? '')
      return importedPathCall || localPathCall || canonicalPathCall
    }
    if (node.type === 'ConditionalExpression') {
      return (
        pathExpression(node.consequent, locals) &&
        pathExpression(node.alternate, locals)
      )
    }
    if (node.type === 'LogicalExpression') {
      return (
        pathExpression(node.left as SyntaxNode | undefined, locals) ||
        pathExpression(node.right as SyntaxNode | undefined, locals)
      )
    }
    if (node.type === 'ObjectExpression') {
      const properties = node.properties ?? []
      return (
        properties.length > 0 &&
        properties.every(
          property =>
            property.type === 'Property' &&
            pathExpression(property.value as SyntaxNode | undefined, locals),
        )
      )
    }
    if (
      node.type === 'TSAsExpression' ||
      node.type === 'TypeCastExpression' ||
      node.type === 'AwaitExpression'
    ) {
      return pathExpression(node.expression ?? node.argument, locals)
    }
    return false
  }
  const pathFactories = new Set<string>()
  for (const name of exportNames) {
    const fn = functionNodes.get(name)
    if (
      !fn ||
      !/(?:Path|Paths|Dir|Directory|Root|File)$/u.test(name) ||
      hasLoopOrFilesystemProbe(fn.body ?? {})
    )
      continue
    const returns: SyntaxNode[] = []
    containsNode(fn.body, node => {
      if (node.type === 'ReturnStatement' && isNode(node.argument)) {
        returns.push(node.argument)
      }
      return false
    })
    if (
      returns.length > 0 &&
      returns.every(value =>
        pathExpression(
          value,
          new Set([...canonicalFactories, ...pathFactories]),
        ),
      )
    )
      pathFactories.add(name)
  }
  const localPaths = new Set([...canonicalFactories, ...pathFactories])
  for (const name of exportNames) {
    const init = constantNodes.get(name)
    if (
      /(?:^|_)(?:PATH|PATHS|DIR|DIRECTORY|ROOT|FILE)(?:$|_)/iu.test(name) &&
      pathExpression(init, localPaths)
    )
      return true
  }
  return pathFactories.size > 0
}

export function inspectPathLayout(
  files: readonly string[],
  sources: ReadonlyMap<string, string> = new Map(),
): PathLayoutFinding[] {
  const normalized = files.map(normalizePath)
  const findings: PathLayoutFinding[] = []
  for (const file of normalized) {
    if (isNeverGated(file)) {
      continue
    }
    const match =
      /^((?:template\/(?:(?:base|generated|preset)\/(?:universal|conditional\/[^/]+)|overrides\/[^/]+)\/)?scripts\/(?:keel|repo)\/)(.+)\.[cm]?[jt]s$/.exec(
        normalizePath(file),
      )
    if (!match) {
      continue
    }
    const root = match[1]!
    const relative = match[2]!
    const segments = relative.split('/')
    const index = segments.indexOf('paths')
    if (index < 0) {
      continue
    }
    const source = sources.get(file)
    if (source === undefined && sources.size > 0) {
      findings.push({
        file,
        code: 'unknown-path-classification',
        expected: 'source content to classify the path provider',
      })
      continue
    }
    const isPathProvider =
      source === undefined ? true : hasPathDefinition(source, file)
    if (isPathProvider === undefined) {
      findings.push({
        file,
        code: 'unknown-path-classification',
        expected: 'parseable source to classify a path provider',
      })
      continue
    }
    if (!isPathProvider) {
      continue
    }
    if (index !== 0) {
      findings.push({
        file,
        code: 'nested-path-directory',
        expected:
          root +
          'paths/' +
          segments
            .flatMap((segment, i) => (i === index ? [] : [segment]))
            .join('/') +
          path.posix.extname(file),
      })
      continue
    }
    if (segments.length <= 2) {
      continue
    }
    const domain = segments[1]!
    const sourcePrefix = root + domain + '/'
    if (!normalized.some(source => source.startsWith(sourcePrefix))) {
      findings.push({
        file,
        code: 'unknown-path-domain',
        expected: 'a domain present below ' + root,
      })
    }
  }
  return findings
}
