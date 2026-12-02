/**
 * @file Spawn `process.execPath`, never the bare interpreter name: a PATH
 *   lookup can miss it or pick a different one. SEA builds bypass.
 */

import type { AstNode, RuleContext } from '../../lib/rule/types.mts'

const BYPASS_RE = /prefer-exec-path:\s*(?:intentional|sea)/

// spawn, spawnSync, execFile, execBin, … in node:child_process and the
// vowen's own wrappers.
const SPAWN_RE = /^(?:exec|spawn)/

const NODE_LITERAL = 'node'

const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Prefer `process.execPath` over a bare interpreter name when spawning node.',
      category: 'Best Practices',
      recommended: true,
    },
    fixable: 'code',
    messages: {
      bareNode:
        'Spawn `process.execPath`. A PATH lookup can miss the interpreter or pick a different one. Inside a Node SEA use the `prefer-exec-path: sea` bypass, since execPath is the packaged binary there.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    const sourceCode = context.getSourceCode
      ? context.getSourceCode()
      : context.sourceCode

    function hasBypassComment(node: AstNode) {
      const before = sourceCode.getCommentsBefore(node)
      const after = sourceCode.getCommentsAfter(node)
      for (const c of [...before, ...after]) {
        if (BYPASS_RE.test(c.value)) {
          return true
        }
      }
      return false
    }

    function findEnclosingStatement(node: AstNode) {
      let cur = node.parent
      while (cur) {
        if (
          cur.type === 'ExpressionStatement' ||
          cur.type === 'ReturnStatement' ||
          cur.type === 'ThrowStatement' ||
          cur.type === 'VariableDeclaration'
        ) {
          return cur
        }
        cur = cur.parent
      }
      return undefined
    }

    function calleeName(callee: AstNode | undefined): string | undefined {
      if (!callee) {
        return undefined
      }
      if (callee.type === 'Identifier') {
        return callee.name
      }
      if (callee.type === 'MemberExpression' && callee.property) {
        return callee.property.type === 'Identifier'
          ? callee.property.name
          : undefined
      }
      return undefined
    }

    return {
      CallExpression(node: AstNode<'CallExpression'>) {
        const name = calleeName(node.callee)
        if (!name || !SPAWN_RE.test(name)) {
          return
        }
        const first = node.arguments?.[0]
        if (
          !first ||
          first.type !== 'Literal' ||
          first.value !== NODE_LITERAL
        ) {
          return
        }
        const stmt = findEnclosingStatement(node)
        if (hasBypassComment(node) || (stmt && hasBypassComment(stmt))) {
          return
        }
        context.report({
          fix(fixer) {
            return fixer.replaceText(first, 'process.execPath')
          },
          messageId: 'bareNode',
          node: first,
        })
      },
    }
  },
}

export default rule
