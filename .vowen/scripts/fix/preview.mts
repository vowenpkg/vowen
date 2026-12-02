type AstRecord = Record<string, unknown>

export function findRepoFixPreviewInitializer(
  body: readonly unknown[],
): unknown {
  for (const statement of body) {
    const declaration = astProperty(statement, 'declaration')
    if (astType(statement) !== 'ExportNamedDeclaration' || !declaration) {
      continue
    }
    if (astType(declaration) !== 'VariableDeclaration') {
      continue
    }
    const declarations = astArray(declaration, 'declarations')
    for (const declarator of declarations ?? []) {
      const identifier = astProperty(declarator, 'id')
      if (
        astType(identifier) === 'Identifier' &&
        astProperty(identifier, 'name') === 'fixPreview'
      ) {
        return evaluateStaticFixPreview(astProperty(declarator, 'init'))
      }
    }
  }
  return undefined
}

function evaluateStaticFixPreview(node: unknown): unknown {
  if (astType(node) === 'Literal') {
    return astProperty(node, 'value')
  }
  if (astType(node) === 'ArrayExpression') {
    const elements = astArray(node, 'elements')
    if (!elements) {
      throwInvalidPreviewLiteral()
    }
    return elements.map(evaluateStaticFixPreview)
  }
  if (astType(node) === 'ObjectExpression') {
    const result: Record<string, unknown> = { __proto__: null }
    const properties = astArray(node, 'properties')
    if (!properties) {
      throwInvalidPreviewLiteral()
    }
    for (const property of properties) {
      addStaticFixPreviewProperty(result, property)
    }
    return result
  }
  throwInvalidPreviewLiteral()
}

function addStaticFixPreviewProperty(
  result: Record<string, unknown>,
  property: unknown,
): void {
  if (
    astType(property) !== 'Property' ||
    astProperty(property, 'kind') !== 'init' ||
    astProperty(property, 'computed') === true ||
    astProperty(property, 'method') === true ||
    astProperty(property, 'shorthand') === true
  ) {
    throwInvalidPreviewLiteral()
  }
  const key = staticPropertyName(astProperty(property, 'key'))
  if (!key || Object.hasOwn(result, key)) {
    throwInvalidPreviewLiteral()
  }
  result[key] = evaluateStaticFixPreview(astProperty(property, 'value'))
}

function staticPropertyName(node: unknown): string | undefined {
  if (astType(node) === 'Identifier') {
    return astProperty(node, 'name') as string | undefined
  }
  return astType(node) === 'Literal' &&
    typeof astProperty(node, 'value') === 'string'
    ? (astProperty(node, 'value') as string)
    : undefined
}

function astArray(node: unknown, key: string): unknown[] | undefined {
  const value = astProperty(node, key)
  return Array.isArray(value) ? value : undefined
}

function astProperty(node: unknown, key: string): unknown {
  return node !== null && typeof node === 'object'
    ? (node as AstRecord)[key]
    : undefined
}

function astType(node: unknown): string | undefined {
  const type = astProperty(node, 'type')
  return typeof type === 'string' ? type : undefined
}

function throwInvalidPreviewLiteral(): never {
  throw new Error(
    'Repository repair preview is invalid. Where: scripts/repo/fix/index.mts. Saw executable preview metadata; wanted static object, array, and string literals only. Fix: remove calls, spreads, getters, and computed properties.',
  )
}
