// ESTree traversal, scope shadowing, and static property/write helpers
// for the direct-cjs-calls Rolldown plugin.

export function walkChildren(node, visit) {
  for (const [key, value] of Object.entries(node)) {
    if (key === 'type' || key === 'start' || key === 'end' || !value) {
      continue
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item.type === 'string') {
          visit(item, key)
        }
      }
    } else if (typeof value.type === 'string') {
      visit(value, key)
    }
  }
}

export function collectPatternNames(node, out) {
  if (!node) {
    return
  }
  if (node.type === 'Identifier') {
    out.add(node.name)
  } else if (node.type === 'AssignmentPattern') {
    collectPatternNames(node.left, out)
  } else if (node.type === 'RestElement') {
    collectPatternNames(node.argument, out)
  } else if (node.type === 'ArrayPattern') {
    for (const element of node.elements) {
      collectPatternNames(element, out)
    }
  } else if (node.type === 'ObjectPattern') {
    for (const prop of node.properties) {
      collectPatternNames(
        prop.type === 'RestElement' ? prop.argument : prop.value,
        out,
      )
    }
  }
}

function isScopeBoundary(type) {
  return (
    type === 'FunctionDeclaration' ||
    type === 'FunctionExpression' ||
    type === 'ArrowFunctionExpression' ||
    type === 'ClassDeclaration' ||
    type === 'ClassExpression' ||
    type === 'StaticBlock'
  )
}

function collectVarDecls(node, out) {
  if (node.type === 'VariableDeclaration' && node.kind === 'var') {
    for (const decl of node.declarations) {
      collectPatternNames(decl.id, out)
    }
    return
  }
  if (isScopeBoundary(node.type)) {
    return
  }
  walkChildren(node, child => collectVarDecls(child, out))
}

function collectBlockLexicalNames(statements, out) {
  for (const stmt of statements) {
    if (stmt.type === 'VariableDeclaration' && stmt.kind !== 'var') {
      for (const decl of stmt.declarations) {
        collectPatternNames(decl.id, out)
      }
    } else if (
      (stmt.type === 'FunctionDeclaration' ||
        stmt.type === 'ClassDeclaration') &&
      stmt.id
    ) {
      out.add(stmt.id.name)
    }
  }
}

export function countHoistedDecls(statements, directNodes, counts) {
  const bump = name => counts.set(name, (counts.get(name) ?? 0) + 1)
  const scan = node => {
    if (node.type === 'FunctionDeclaration') {
      if (!directNodes.has(node) && node.id) {
        bump(node.id.name)
      }
      return
    }
    if (isScopeBoundary(node.type)) {
      return
    }
    if (node.type === 'VariableDeclaration' && node.kind === 'var') {
      for (const decl of node.declarations) {
        if (directNodes.has(decl)) {
          continue
        }
        const names = new Set()
        collectPatternNames(decl.id, names)
        for (const name of names) {
          bump(name)
        }
      }
      return
    }
    walkChildren(node, scan)
  }
  for (const stmt of statements) {
    scan(stmt)
  }
}

export function collectWrites(root, out) {
  const scan = node => {
    if (node.type === 'AssignmentExpression') {
      collectPatternNames(node.left, out)
    } else if (node.type === 'UpdateExpression') {
      collectPatternNames(node.argument, out)
    } else if (
      (node.type === 'ForInStatement' || node.type === 'ForOfStatement') &&
      node.left.type !== 'VariableDeclaration'
    ) {
      collectPatternNames(node.left, out)
    }
    walkChildren(node, scan)
  }
  scan(root)
}

export function staticPropertyName(member) {
  if (!member.computed && member.property.type === 'Identifier') {
    return member.property.name
  }
  if (
    member.computed &&
    member.property.type === 'Literal' &&
    typeof member.property.value === 'string'
  ) {
    return member.property.value
  }
  return null
}

export function staticObjectKeyName(prop) {
  if (!prop.computed && prop.key.type === 'Identifier') {
    return prop.key.name
  }
  if (prop.key.type === 'Literal' && typeof prop.key.value === 'string') {
    return prop.key.value
  }
  return null
}

export function isMemberOfIdent(node, identName, propName) {
  return (
    node.type === 'MemberExpression' &&
    !node.optional &&
    node.object.type === 'Identifier' &&
    node.object.name === identName &&
    (propName === undefined || staticPropertyName(node) === propName)
  )
}

export function isModuleExportsMember(node, moduleParam) {
  return (
    moduleParam !== null &&
    node.type === 'MemberExpression' &&
    !node.optional &&
    isMemberOfIdent(node.object, moduleParam, 'exports')
  )
}

export function isNonReferenceIdent(parent, parentKey) {
  if (parent.type === 'MemberExpression') {
    return parentKey === 'property' && !parent.computed
  }
  if (parent.type === 'Property') {
    return parentKey === 'key' && !parent.computed && !parent.shorthand
  }
  if (
    parent.type === 'MethodDefinition' ||
    parent.type === 'PropertyDefinition'
  ) {
    return parentKey === 'key' && !parent.computed
  }
  if (
    parent.type === 'LabeledStatement' ||
    parent.type === 'BreakStatement' ||
    parent.type === 'ContinueStatement'
  ) {
    return parentKey === 'label'
  }
  if (parent.type === 'ImportSpecifier') {
    return parentKey === 'imported'
  }
  if (parent.type === 'ExportSpecifier') {
    return parentKey === 'exported'
  }
  return false
}

export function isWriteTarget(parent, parentKey, grandparent) {
  if (parent.type === 'AssignmentExpression') {
    return parentKey === 'left'
  }
  if (parent.type === 'UpdateExpression') {
    return parentKey === 'argument'
  }
  if (parent.type === 'UnaryExpression') {
    return parent.operator === 'delete' && parentKey === 'argument'
  }
  if (parent.type === 'ForInStatement' || parent.type === 'ForOfStatement') {
    return parentKey === 'left'
  }
  if (parent.type === 'AssignmentPattern') {
    return parentKey === 'left'
  }
  if (parent.type === 'RestElement') {
    return parentKey === 'argument'
  }
  if (parent.type === 'ArrayPattern') {
    return true
  }
  return (
    parent.type === 'Property' &&
    parentKey === 'value' &&
    grandparent?.type === 'ObjectPattern'
  )
}

function isFunctionNode(node) {
  return (
    node.type === 'FunctionDeclaration' ||
    node.type === 'FunctionExpression' ||
    node.type === 'ArrowFunctionExpression'
  )
}

function collectFunctionParamScope(node) {
  const scope = new Set()
  if (node.type === 'FunctionExpression' && node.id) {
    scope.add(node.id.name)
  }
  for (const param of node.params) {
    collectPatternNames(param, scope)
  }
  return scope
}

function collectFunctionBodyVarScope(node) {
  if (node.body.type !== 'BlockStatement') {
    return null
  }
  const scope = new Set()
  collectVarDecls(node.body, scope)
  return scope
}

function collectSwitchCaseScope(node) {
  const scope = new Set()
  for (const item of node.cases) {
    collectBlockLexicalNames(item.consequent, scope)
  }
  return scope
}

function collectForScope(node) {
  const decl = node.type === 'ForStatement' ? node.init : node.left
  if (decl?.type !== 'VariableDeclaration') {
    return null
  }
  const scope = new Set()
  for (const item of decl.declarations) {
    collectPatternNames(item.id, scope)
  }
  return scope
}

function collectNodeScope(node) {
  if (node.type === 'BlockStatement') {
    const scope = new Set()
    collectBlockLexicalNames(node.body, scope)
    return scope
  }
  if (node.type === 'StaticBlock') {
    const scope = new Set()
    for (const stmt of node.body) {
      collectVarDecls(stmt, scope)
    }
    collectBlockLexicalNames(node.body, scope)
    return scope
  }
  if (node.type === 'CatchClause' && node.param) {
    const scope = new Set()
    collectPatternNames(node.param, scope)
    return scope
  }
  if (
    node.type === 'ForStatement' ||
    node.type === 'ForInStatement' ||
    node.type === 'ForOfStatement'
  ) {
    return collectForScope(node)
  }
  return null
}

function runWithScope(shadowStack, scope, fn) {
  if (scope && scope.size > 0) {
    shadowStack.push(scope)
    fn()
    shadowStack.pop()
  } else {
    fn()
  }
}

export function walkScopedChildren(node, shadowStack, visitChild) {
  if (node.type === 'ClassExpression' && node.id) {
    if (node.superClass) {
      visitChild(node.superClass, 'superClass')
    }
    runWithScope(shadowStack, new Set([node.id.name]), () =>
      visitChild(node.body, 'body'),
    )
    return
  }
  if (node.type === 'SwitchStatement') {
    visitChild(node.discriminant, 'discriminant')
    runWithScope(shadowStack, collectSwitchCaseScope(node), () => {
      for (const item of node.cases) {
        visitChild(item, 'cases')
      }
    })
    return
  }
  if (isFunctionNode(node)) {
    runWithScope(shadowStack, collectFunctionParamScope(node), () => {
      for (const param of node.params) {
        visitChild(param, 'params')
      }
      runWithScope(shadowStack, collectFunctionBodyVarScope(node), () =>
        visitChild(node.body, 'body'),
      )
    })
    return
  }
  runWithScope(shadowStack, collectNodeScope(node), () =>
    walkChildren(node, visitChild),
  )
}
