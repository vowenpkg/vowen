// Rewrite indirect `(0, obj.prop)(...)` CJS interop calls to direct `obj.prop(...)`
// calls for allowlisted or provably `this`-free CommonJS bindings (inspired by rspack#17086).

import { walkScopedChildren } from './direct-cjs-calls-ast.mts'
import { collectAutoSafeBindings } from './direct-cjs-calls-bindings.mts'
import {
  applyEdits,
  matchIndirectMemberCall,
  pushCallEdits,
} from './direct-cjs-calls-edit.mts'

function compileMatcher(value, optionName) {
  if (typeof value === 'function') {
    return { empty: false, test: value }
  }
  if (value instanceof RegExp) {
    return {
      empty: false,
      test(objectName) {
        value.lastIndex = 0
        return value.test(objectName)
      },
    }
  }
  if (!Array.isArray(value)) {
    throw new Error(`Invalid ${optionName} matcher`)
  }
  const exactObjects = new Set()
  const exactMembers = new Set()
  const regexes = []
  for (const item of value) {
    if (typeof item === 'string') {
      const dot = item.indexOf('.')
      if (!item || dot === 0 || dot === item.length - 1) {
        throw new Error(`Invalid ${optionName} matcher`)
      }
      if (dot === -1) {
        exactObjects.add(item)
      } else {
        exactMembers.add(item)
      }
    } else if (item instanceof RegExp) {
      regexes.push(item)
    } else {
      throw new Error(`Invalid ${optionName} matcher`)
    }
  }
  const empty =
    exactObjects.size === 0 && exactMembers.size === 0 && regexes.length === 0
  return {
    empty,
    test(objectName, propertyName) {
      if (exactObjects.has(objectName)) {
        return true
      }
      if (
        propertyName !== null &&
        exactMembers.has(`${objectName}.${propertyName}`)
      ) {
        return true
      }
      for (const re of regexes) {
        re.lastIndex = 0
        if (re.test(objectName)) {
          return true
        }
      }
      return false
    },
  }
}

export function directCjsCalls({
  bindings = [],
  exclude = [],
  autoDetect = true,
} = {}) {
  if (typeof autoDetect !== 'boolean') {
    throw new Error('Invalid autoDetect option')
  }
  const includeMatcher = compileMatcher(bindings, 'bindings')
  const excludeMatcher = compileMatcher(exclude, 'exclude')

  return {
    name: 'vowen-direct-cjs-calls',
    renderChunk(code, _chunk, options) {
      if (!autoDetect && includeMatcher.empty) {
        return null
      }
      if (!code.includes(',') || !code.includes('0')) {
        return null
      }

      const ast = this.parse(code)
      const autoSafe = autoDetect ? collectAutoSafeBindings(ast) : new Map()
      if (includeMatcher.empty && autoSafe.size === 0) {
        return null
      }

      const shadowStack = []
      const edits = []

      const isShadowed = name => shadowStack.some(scope => scope.has(name))

      const shouldRewrite = (objectName, propertyName) =>
        !isShadowed(objectName) &&
        !excludeMatcher.test(objectName, propertyName) &&
        (includeMatcher.test(objectName, propertyName) ||
          (propertyName !== null &&
            autoSafe.get(objectName)?.has(propertyName) === true))

      const visit = node => {
        if (node.type === 'WithStatement') {
          visit(node.object)
          return
        }
        const matched = matchIndirectMemberCall(node)
        if (
          matched &&
          shouldRewrite(matched.objectName, matched.propertyName)
        ) {
          pushCallEdits(code, node, matched, edits)
        }
        walkScopedChildren(node, shadowStack, child => visit(child))
      }

      visit(ast)
      if (edits.length === 0) {
        return null
      }
      return applyEdits(code, edits, Boolean(options?.sourcemap))
    },
  }
}
