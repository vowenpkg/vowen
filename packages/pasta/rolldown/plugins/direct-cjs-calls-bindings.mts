// Chunk-level CommonJS binding resolution (`__commonJS` / `__toESM`) and
// escape/mutation pruning for the direct-cjs-calls Rolldown plugin.

import {
  collectPatternNames,
  collectWrites,
  countHoistedDecls,
  isNonReferenceIdent,
  isWriteTarget,
  staticPropertyName,
  walkScopedChildren,
} from './direct-cjs-calls-ast.mts'
import {
  analyzeCjsFactory,
  unwrapCommonJsFactory,
} from './direct-cjs-calls-factory.mts'

const TO_ESM_HELPER_RE = /^__toESM(?:\$\d+)?$/

function unwrapExportDecl(raw) {
  return raw.type === 'ExportNamedDeclaration' && raw.declaration
    ? raw.declaration
    : raw
}

function collectTopLevelInits(ast) {
  const declCounts = new Map()
  const declEntries = new Map()
  const directNodes = new Set()
  const record = (name, entry) => {
    const count = (declCounts.get(name) ?? 0) + 1
    declCounts.set(name, count)
    if (count === 1 && entry) {
      declEntries.set(name, entry)
    } else {
      declEntries.delete(name)
    }
  }
  for (const raw of ast.body) {
    const isExported = raw.type === 'ExportNamedDeclaration'
    const stmt = unwrapExportDecl(raw)
    if (stmt.type === 'VariableDeclaration') {
      for (const decl of stmt.declarations) {
        directNodes.add(decl)
        if (decl.id.type === 'Identifier') {
          record(decl.id.name, isExported ? null : { decl, init: decl.init })
        } else {
          const names = new Set()
          collectPatternNames(decl.id, names)
          for (const name of names) {
            record(name, null)
          }
        }
      }
    } else if (stmt.type === 'FunctionDeclaration' && stmt.id) {
      directNodes.add(stmt)
      record(stmt.id.name, null)
    } else if (stmt.type === 'ClassDeclaration' && stmt.id) {
      record(stmt.id.name, null)
    } else if (stmt.type === 'ImportDeclaration') {
      for (const spec of stmt.specifiers) {
        record(spec.local.name, null)
      }
    }
  }
  countHoistedDecls(ast.body, directNodes, declCounts)
  for (const [name, count] of declCounts) {
    if (count > 1) {
      declEntries.delete(name)
    }
  }
  return declEntries
}

function resolveFactoryCall(call, factorySafeProps) {
  if (!call || call.type !== 'CallExpression' || call.arguments.length !== 0) {
    return null
  }
  if (call.callee.type === 'Identifier') {
    const safeProps = factorySafeProps.get(call.callee.name)
    return safeProps
      ? { safeProps, factoryName: call.callee.name, callNode: call }
      : null
  }
  const inlineCb = unwrapCommonJsFactory(call.callee)
  return inlineCb
    ? {
        safeProps: analyzeCjsFactory(inlineCb),
        factoryName: null,
        callNode: call,
      }
    : null
}

function isReadOnlyMemberChain(ancestors, memberIdx) {
  let parentIdx = memberIdx - 1
  if (ancestors[parentIdx].node.type === 'ChainExpression') {
    parentIdx -= 1
  }
  const parent = ancestors[parentIdx]
  const grandparent = parentIdx > 0 ? ancestors[parentIdx - 1].node : null
  const childKey = ancestors[parentIdx + 1].key
  return !isWriteTarget(parent.node, childKey, grandparent)
}

function pruneMutatedOrEscapedBindings(
  ast,
  autoSafe,
  bindingMeta,
  factoryDecls,
) {
  const escapedFactories = new Set()
  const factoryCalls = new Map()
  const shadowStack = []
  const ancestors = []

  const isShadowed = name => shadowStack.some(scope => scope.has(name))

  const checkBindingUse = name => {
    const meta = bindingMeta.get(name)
    const parentIdx = ancestors.length - 1
    const parent = ancestors[parentIdx]
    if (parent.node === meta.decl && parent.childKey === 'id') {
      return
    }
    if (
      parent.node.type !== 'MemberExpression' ||
      parent.childKey !== 'object'
    ) {
      autoSafe.delete(name)
      return
    }
    if (!isReadOnlyMemberChain(ancestors, parentIdx)) {
      autoSafe.delete(name)
      return
    }
    if (meta.isToEsm) {
      const propName = staticPropertyName(parent.node)
      if (propName === 'default' || propName === null) {
        const gpIdx = parentIdx - 1
        const gp = gpIdx >= 0 ? ancestors[gpIdx] : null
        if (
          !gp ||
          gp.node.type !== 'MemberExpression' ||
          gp.childKey !== 'object' ||
          !isReadOnlyMemberChain(ancestors, gpIdx)
        ) {
          autoSafe.delete(name)
        }
      }
    }
  }

  const checkFactoryUse = name => {
    const parent = ancestors[ancestors.length - 1]
    if (parent.node === factoryDecls.get(name) && parent.childKey === 'id') {
      return
    }
    if (parent.node.type === 'CallExpression' && parent.childKey === 'callee') {
      let calls = factoryCalls.get(name)
      if (!calls) {
        calls = []
        factoryCalls.set(name, calls)
      }
      calls.push(parent.node)
      return
    }
    escapedFactories.add(name)
  }

  const walk = (node, key) => {
    if (
      node.type === 'Identifier' &&
      ancestors.length > 0 &&
      !isNonReferenceIdent(ancestors[ancestors.length - 1].node, key) &&
      !isShadowed(node.name)
    ) {
      if (autoSafe.has(node.name)) {
        checkBindingUse(node.name)
      }
      if (factoryDecls.has(node.name)) {
        checkFactoryUse(node.name)
      }
    }

    const frame = { node, key, childKey: '' }
    ancestors.push(frame)
    walkScopedChildren(node, shadowStack, (child, childKey) => {
      frame.childKey = childKey
      walk(child, childKey)
    })
    ancestors.pop()
  }

  walk(ast, null)

  const allowedCalls = new Set()
  for (const [name] of autoSafe) {
    const meta = bindingMeta.get(name)
    if (meta.factoryName) {
      allowedCalls.add(meta.callNode)
    }
  }

  for (const [factoryName, calls] of factoryCalls) {
    for (const callNode of calls) {
      if (!allowedCalls.has(callNode)) {
        escapedFactories.add(factoryName)
      }
    }
  }

  if (escapedFactories.size > 0) {
    for (const [name] of autoSafe) {
      const factoryName = bindingMeta.get(name).factoryName
      if (factoryName && escapedFactories.has(factoryName)) {
        autoSafe.delete(name)
      }
    }
  }
}

function resolveNamespaceInit(init, factorySafeProps) {
  if (!init || init.type !== 'CallExpression') {
    return null
  }
  const direct = resolveFactoryCall(init, factorySafeProps)
  if (direct) {
    return { ...direct, isToEsm: false }
  }
  if (
    init.callee.type === 'Identifier' &&
    TO_ESM_HELPER_RE.test(init.callee.name) &&
    init.arguments.length >= 1
  ) {
    const wrapped = resolveFactoryCall(init.arguments[0], factorySafeProps)
    if (wrapped) {
      const safeProps = new Set(
        [...wrapped.safeProps].filter(prop => prop !== 'default'),
      )
      return { ...wrapped, safeProps, isToEsm: true }
    }
  }
  return null
}

export function collectAutoSafeBindings(ast) {
  const declEntries = collectTopLevelInits(ast)
  const reassigned = new Set()
  collectWrites(ast, reassigned)

  const factorySafeProps = new Map()
  const factoryDecls = new Map()
  for (const [name, entry] of declEntries) {
    if (reassigned.has(name)) {
      continue
    }
    const cb = unwrapCommonJsFactory(entry.init)
    if (cb) {
      factorySafeProps.set(name, analyzeCjsFactory(cb))
      factoryDecls.set(name, entry.decl)
    }
  }

  const autoSafe = new Map()
  const bindingMeta = new Map()
  for (const [name, entry] of declEntries) {
    if (reassigned.has(name)) {
      continue
    }
    const resolved = resolveNamespaceInit(entry.init, factorySafeProps)
    if (resolved && resolved.safeProps.size > 0) {
      autoSafe.set(name, resolved.safeProps)
      bindingMeta.set(name, {
        decl: entry.decl,
        factoryName: resolved.factoryName,
        callNode: resolved.callNode,
        isToEsm: resolved.isToEsm,
      })
    }
  }

  if (autoSafe.size > 0) {
    pruneMutatedOrEscapedBindings(ast, autoSafe, bindingMeta, factoryDecls)
  }
  return autoSafe
}
