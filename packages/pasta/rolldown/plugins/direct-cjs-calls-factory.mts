// CommonJS factory (`__commonJS` / `__commonJSMin`) analysis that proves which
// exported properties are `this`-free and never observe or alias `exports`/`module`.

import {
  collectPatternNames,
  collectWrites,
  countHoistedDecls,
  isMemberOfIdent,
  isModuleExportsMember,
  isNonReferenceIdent,
  staticObjectKeyName,
  staticPropertyName,
  walkChildren,
} from './direct-cjs-calls-ast.mts'

const COMMONJS_HELPER_RE = /^__commonJS(?:Min)?(?:\$\d+)?$/

function isThisFreeFunctionNode(fn) {
  if (fn.type === 'ArrowFunctionExpression') {
    return true
  }
  if (fn.type !== 'FunctionExpression' && fn.type !== 'FunctionDeclaration') {
    return false
  }
  let safe = true
  const scan = node => {
    if (!safe) {
      return
    }
    if (
      node.type === 'ThisExpression' ||
      node.type === 'Super' ||
      node.type === 'WithStatement' ||
      (node.type === 'CallExpression' &&
        node.callee.type === 'Identifier' &&
        node.callee.name === 'eval')
    ) {
      safe = false
      return
    }
    if (
      node !== fn &&
      (node.type === 'FunctionDeclaration' ||
        node.type === 'FunctionExpression')
    ) {
      return
    }
    walkChildren(node, scan)
  }
  for (const param of fn.params) {
    scan(param)
  }
  scan(fn.body)
  return safe
}

export function unwrapCommonJsFactory(node) {
  if (
    !node ||
    node.type !== 'CallExpression' ||
    node.callee.type !== 'Identifier' ||
    !COMMONJS_HELPER_RE.test(node.callee.name) ||
    node.arguments.length < 1
  ) {
    return null
  }
  const cb = node.arguments[0]
  if (
    (cb.type === 'FunctionExpression' ||
      cb.type === 'ArrowFunctionExpression') &&
    !cb.async &&
    !cb.generator &&
    cb.body.type === 'BlockStatement'
  ) {
    return cb
  }
  return null
}

function collectFactoryLocalFns(bodyStatements) {
  const counts = new Map()
  const localFns = new Map()
  const directNodes = new Set()
  const record = (name, fnNode) => {
    const count = (counts.get(name) ?? 0) + 1
    counts.set(name, count)
    if (count === 1 && fnNode) {
      localFns.set(name, fnNode)
    } else {
      localFns.delete(name)
    }
  }
  for (const stmt of bodyStatements) {
    if (stmt.type === 'FunctionDeclaration' && stmt.id) {
      directNodes.add(stmt)
      record(stmt.id.name, stmt)
    } else if (stmt.type === 'ClassDeclaration' && stmt.id) {
      record(stmt.id.name, null)
    } else if (stmt.type === 'VariableDeclaration') {
      for (const decl of stmt.declarations) {
        directNodes.add(decl)
        if (decl.id.type === 'Identifier') {
          const isFn =
            decl.init &&
            (decl.init.type === 'FunctionExpression' ||
              decl.init.type === 'ArrowFunctionExpression')
          record(decl.id.name, isFn ? decl.init : null)
        } else {
          const names = new Set()
          collectPatternNames(decl.id, names)
          for (const name of names) {
            record(name, null)
          }
        }
      }
    }
  }
  countHoistedDecls(bodyStatements, directNodes, counts)
  for (const [name, count] of counts) {
    if (count > 1) {
      localFns.delete(name)
    }
  }
  return localFns
}

function extractFactoryParams(cb) {
  if (cb.params.length < 1 || cb.params.length > 2) {
    return null
  }
  if (cb.params[0].type !== 'Identifier') {
    return null
  }
  const exportsParam = cb.params[0].name
  if (cb.params.length === 1) {
    return { exportsParam, modName: null }
  }
  if (
    cb.params[1].type !== 'Identifier' ||
    cb.params[1].name === exportsParam
  ) {
    return null
  }
  return { exportsParam, modName: cb.params[1].name }
}

function isDynamicScopeEscape(node) {
  return (
    node.type === 'WithStatement' ||
    (node.type === 'CallExpression' &&
      !node.optional &&
      node.callee.type === 'Identifier' &&
      node.callee.name === 'eval')
  )
}

export function analyzeCjsFactory(cb) {
  const params = extractFactoryParams(cb)
  if (!params) {
    return new Set()
  }
  const { exportsParam, modName } = params
  const checkArguments = cb.type === 'FunctionExpression'

  const localFns = collectFactoryLocalFns(cb.body.body)
  const localReassigned = new Set()
  collectWrites(cb.body, localReassigned)

  const isSafeExportExpr = expr => {
    if (expr.type === 'Identifier') {
      const fn = localReassigned.has(expr.name) ? null : localFns.get(expr.name)
      return fn ? isThisFreeFunctionNode(fn) : false
    }
    return isThisFreeFunctionNode(expr)
  }

  const assignedCounts = new Map()
  const safeProps = new Set()
  const state = {
    sawExportsPropWrite: false,
    sawModuleExportsReplace: false,
    bailed: false,
  }

  const recordExport = (propName, expr) => {
    const count = (assignedCounts.get(propName) ?? 0) + 1
    assignedCounts.set(propName, count)
    if (
      count === 1 &&
      !(propName in Object.prototype) &&
      isSafeExportExpr(expr)
    ) {
      safeProps.add(propName)
    } else {
      safeProps.delete(propName)
    }
  }

  const checkNoExportRef = (node, parent, parentKey, insideNestedFn) => {
    if (state.bailed) {
      return
    }
    if (!insideNestedFn && isDynamicScopeEscape(node)) {
      state.bailed = true
      return
    }
    if (node.type === 'Identifier' && !isNonReferenceIdent(parent, parentKey)) {
      if (
        node.name === exportsParam ||
        node.name === modName ||
        (checkArguments && !insideNestedFn && node.name === 'arguments')
      ) {
        state.bailed = true
        return
      }
    }
    const nextNestedFn =
      insideNestedFn ||
      node.type === 'FunctionDeclaration' ||
      node.type === 'FunctionExpression'
    walkChildren(node, (child, key) =>
      checkNoExportRef(child, node, key, nextNestedFn),
    )
  }

  const handlePropAssignment = (expr, isExportsIdent) => {
    if (isExportsIdent) {
      if (state.sawModuleExportsReplace) {
        state.bailed = true
        return
      }
      state.sawExportsPropWrite = true
    } else if (!state.sawModuleExportsReplace) {
      state.sawExportsPropWrite = true
    }
    const propName = staticPropertyName(expr.left)
    if (propName === null || propName === '__proto__') {
      state.bailed = true
      return
    }
    recordExport(propName, expr.right)
    checkNoExportRef(expr.right, expr, 'right', false)
  }

  const handleModuleExportsReplace = expr => {
    if (
      state.sawModuleExportsReplace ||
      state.sawExportsPropWrite ||
      expr.right.type !== 'ObjectExpression'
    ) {
      state.bailed = true
      return
    }
    state.sawModuleExportsReplace = true
    for (const prop of expr.right.properties) {
      const propName =
        prop.type === 'Property' && prop.kind === 'init'
          ? staticObjectKeyName(prop)
          : null
      if (propName === null || propName === '__proto__') {
        state.bailed = true
        return
      }
      recordExport(propName, prop.value)
      checkNoExportRef(prop.value, prop, 'value', false)
    }
  }

  const inspectTopLevelStatement = stmt => {
    const expr =
      stmt.type === 'ExpressionStatement' &&
      stmt.expression.type === 'AssignmentExpression' &&
      stmt.expression.operator === '='
        ? stmt.expression
        : null
    if (expr && isMemberOfIdent(expr.left, exportsParam)) {
      handlePropAssignment(expr, true)
    } else if (expr && isModuleExportsMember(expr.left, modName)) {
      handlePropAssignment(expr, false)
    } else if (
      expr &&
      modName !== null &&
      isMemberOfIdent(expr.left, modName, 'exports')
    ) {
      handleModuleExportsReplace(expr)
    } else {
      checkNoExportRef(stmt, cb.body, 'body', false)
    }
  }

  for (const stmt of cb.body.body) {
    if (state.bailed) {
      break
    }
    inspectTopLevelStatement(stmt)
  }

  return state.bailed ? new Set() : safeProps
}
