import { isBuiltin, stripTypeScriptTypes } from 'node:module'
// Callers provide the AST parser. No source-text matching is used for rewrites.
export function convertSource(text, parseAst, typed = true) {
  const source = typed ? stripTypeScriptTypes(text) : text
  const ast = parseAst(source)
  const calls = [],
    identifiers = new Set()
  function checkBinding(pattern) {
    if (!pattern) return
    if (pattern.type === 'Identifier' && pattern.name === 'require')
      throw new Error('Locally bound require needs review')
    if (pattern.type === 'RestElement') checkBinding(pattern.argument)
    if (pattern.type === 'AssignmentPattern') checkBinding(pattern.left)
    if (pattern.type === 'ArrayPattern') {
      const { elements } = pattern
      for (let i = 0, { length } = elements; i < length; i += 1) {
        checkBinding(elements[i])
      }
    }
    if (pattern.type === 'ObjectPattern') {
      const { properties } = pattern
      for (let i = 0, { length } = properties; i < length; i += 1) {
        const property = properties[i]
        checkBinding(
          property.type === 'RestElement' ? property.argument : property.value,
        )
      }
    }
  }
  function visit(node, parent) {
    if (!node || typeof node !== 'object') return
    if (node.type === 'VariableDeclarator') checkBinding(node.id)
    if (
      [
        'FunctionDeclaration',
        'FunctionExpression',
        'ArrowFunctionExpression',
      ].includes(node.type)
    ) {
      checkBinding(node.id)
      const { params } = node
      for (let i = 0, { length } = params; i < length; i += 1) {
        checkBinding(params[i])
      }
    }
    if (node.type === 'CatchClause') checkBinding(node.param)
    if (node.type === 'ImportDeclaration') {
      const { specifiers } = node
      for (let i = 0, { length } = specifiers; i < length; i += 1) {
        checkBinding(specifiers[i].local)
      }
    }
    if (['ClassDeclaration', 'ClassExpression'].includes(node.type))
      checkBinding(node.id)
    if (node.type === 'AssignmentExpression') checkBinding(node.left)
    if (node.type === 'Identifier') {
      identifiers.add(node.name)
      if (
        node.name === 'require' &&
        ((parent?.type === 'VariableDeclarator' && parent.id === node) ||
          parent?.params?.includes(node))
      )
        throw new Error('Locally bound require needs review')
    }
    if (node.type === 'ImportExpression')
      throw new Error('Dynamic imports require review')
    if (
      node.type === 'CallExpression' &&
      node.callee.type === 'Identifier' &&
      node.callee.name === 'require'
    ) {
      const argument = node.arguments[0]
      if (
        node.arguments.length !== 1 ||
        argument?.type !== 'Literal' ||
        typeof argument.value !== 'string' ||
        !isBuiltin(argument.value)
      )
        throw new Error('Non-builtin or dynamic require needs review')
      calls.push({
        start: node.start,
        end: node.end,
        specifier: argument.value,
      })
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (let i = 0, { length } = value; i < length; i += 1) {
          visit(value[i], node)
        }
      } else if (value && typeof value === 'object') {
        visit(value, node)
      }
    }
  }
  visit(ast)
  const imports = new Map()
  for (const call of calls) {
    if (!imports.has(call.specifier)) {
      let name = '__vowenBuiltin' + imports.size
      while (identifiers.has(name)) name += '_'
      identifiers.add(name)
      imports.set(call.specifier, name)
    }
  }
  let output = source
  for (const call of calls.toSorted((a, b) => b.start - a.start))
    output =
      output.slice(0, call.start) +
      imports.get(call.specifier) +
      output.slice(call.end)
  const prefix = [...imports]
    .map(
      ([specifier, name]) =>
        `import ${name} from ${JSON.stringify(specifier)};`,
    )
    .join('\n')
  return prefix + '\n' + output
}
