import { tryParse } from '../../../packages/ai/catalog/hooks/vowen/_shared/ast/core.mts'
import {
  isEntryGuardCondition,
  runMainCallOf,
  shortCircuitGuardAction,
  topLevelRunsPipeline,
} from './syntax.mts'

import type { EstreeNode } from './syntax.mts'

function isEntrySyntaxNode(value: unknown): value is EstreeNode {
  return (
    value !== null &&
    typeof value === 'object' &&
    'type' in value &&
    typeof value.type === 'string'
  )
}

function pushEntrySyntaxChildren(
  node: EstreeNode,
  pending: EstreeNode[],
): void {
  const values: readonly unknown[] = Object.values(node)
  for (let i = 0, { length } = values; i < length; i += 1) {
    const value = values[i]
    if (Array.isArray(value)) {
      const candidates: readonly unknown[] = value
      for (
        let j = 0, { length: candidateCount } = candidates;
        j < candidateCount;
        j += 1
      ) {
        const candidate = candidates[j]
        if (isEntrySyntaxNode(candidate)) {
          pending.push(candidate)
        }
      }
    } else if (isEntrySyntaxNode(value)) {
      pending.push(value)
    }
  }
}

function hasEntryGuardInTree(program: EstreeNode): boolean {
  const pending = [program]
  while (pending.length > 0) {
    const node = pending.pop()!
    switch (node.type) {
      case 'ArrowFunctionExpression':
      case 'ClassDeclaration':
      case 'ClassExpression':
      case 'FunctionDeclaration':
      case 'FunctionExpression':
        continue
      case 'IfStatement':
        if (node.test !== undefined && isEntryGuardCondition(node.test)) {
          return true
        }
        continue
      case 'ExpressionStatement':
        if (
          (node.expression && shortCircuitGuardAction(node.expression)) ||
          runMainCallOf(node)
        ) {
          return true
        }
        continue
    }
    pushEntrySyntaxChildren(node, pending)
  }
  return false
}

export function inspectEntryScriptSyntax(text: string): {
  hasEntryGuard: boolean
  parseable: boolean
  runsOnImport: boolean
} {
  const program = tryParse(text) as EstreeNode | undefined
  if (!program || !Array.isArray(program.body)) {
    return {
      hasEntryGuard: false,
      parseable: false,
      runsOnImport: false,
    }
  }
  return {
    hasEntryGuard: hasEntryGuardInTree(program),
    parseable: true,
    runsOnImport: topLevelRunsPipeline(program.body),
  }
}
