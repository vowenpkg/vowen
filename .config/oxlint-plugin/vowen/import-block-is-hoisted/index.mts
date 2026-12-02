/**
 * @file Imports precede executable statements. Type declarations and
 *   re-exports may share the import region.
 *   Imports are HOISTED. An `import` written halfway down a file still runs
 *   before the first statement, so its position communicates an execution
 *   order that does not exist. Vitest hoists `vi.mock` before static imports;
 *   `vi.doMock` instead affects subsequent dynamic imports.
 *   This repo lost a whole checkout to that illusion. A suite mocked one
 *   module specifier and imported a DIFFERENT one a few lines below the mock,
 *   so the redirect never applied, a path constant stayed pointed at the live
 *   tree, and the teardown deleted it. Reading top to bottom, the mock looked
 *   like it covered the import.
 *   One contiguous block makes the set of specifiers scannable, which is what
 *   turns that mismatch into something a reviewer can see. A `vi.doMock`
 *   setup needs a subsequent dynamic import to observe that runtime mock.
 */

import { makeBypassChecker } from '../../lib/comment/markers.mts'

import type { AstNode, RuleContext } from '../../lib/rule/types.mts'

/**
 * Statement types that may precede the import block.
 *
 * A directive such as `'use strict'` is required to come first, and an
 * `ExpressionStatement` holding only a string literal is how it parses.
 */
export function isPrologueStatement(node: AstNode): boolean {
  return (
    node.type === 'ExpressionStatement' &&
    node.expression?.type === 'Literal' &&
    typeof node.expression.value === 'string'
  )
}

/**
 * Whether a top-level node runs no code, so an import below it is still in the
 * hoisted region.
 *
 * A re-export (`export * from`, `export { x } from`, a bare `export { x }`)
 * is linked with the imports, not executed after them. A type alias or
 * interface is erased outright. None of them create the false reading this
 * rule is about, so none of them close the import block.
 */
export function isNonExecutingModuleNode(node: AstNode): boolean {
  const { type } = node
  if (
    type === 'ExportAllDeclaration' ||
    type === 'TSInterfaceDeclaration' ||
    type === 'TSTypeAliasDeclaration'
  ) {
    return true
  }
  if (type !== 'ExportNamedDeclaration') {
    return false
  }
  // `export … from '…'` and `export { x }` carry no runtime initializer.
  const declaration = node.declaration
  if (!declaration) {
    return true
  }
  return (
    declaration.type === 'TSInterfaceDeclaration' ||
    declaration.type === 'TSTypeAliasDeclaration'
  )
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Imports precede executable statements in the module.',
      category: 'Best Practices',
      recommended: true,
    },
    messages: {
      importAfterStatement:
        'Import is below executable code. Move it into the top import region while preserving dependency order. Vitest hoists vi.mock; vi.doMock requires a subsequent dynamic import.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    const hasBypassComment = makeBypassChecker(context, 'import-block-hoisted')

    return {
      Program(node: AstNode<'Program'>) {
        const body = node.body
        if (!Array.isArray(body)) {
          return
        }
        let seenStatement = false
        for (const statement of body) {
          if (statement.type !== 'ImportDeclaration') {
            if (
              !isPrologueStatement(statement) &&
              !isNonExecutingModuleNode(statement)
            ) {
              seenStatement = true
            }
            continue
          }
          if (seenStatement && !hasBypassComment(statement)) {
            context.report({
              node: statement,
              messageId: 'importAfterStatement',
            })
          }
        }
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
