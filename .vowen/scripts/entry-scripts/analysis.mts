import { parseSync } from 'rolldown/utils'
import {
  isEntryGuardCondition,
  runMainCallOf,
  shortCircuitGuardAction,
  topLevelRunsPipeline,
} from './syntax.mts'

import type { EstreeNode } from './syntax.mts'

const ENTRY_PARSE_OPTIONS = { preserveParens: false } as const

interface SwitchCaseNode {
  readonly consequent?: readonly EstreeNode[] | undefined
}

interface StatementContainerNode extends EstreeNode {
  readonly block?: EstreeNode | undefined
  readonly cases?: readonly SwitchCaseNode[] | undefined
  readonly finalizer?: EstreeNode | undefined
  readonly handler?: { readonly body?: EstreeNode | undefined } | undefined
}

const SINGLE_BODY_STATEMENT_TYPES = new Set([
  'DoWhileStatement',
  'ForInStatement',
  'ForOfStatement',
  'ForStatement',
  'LabeledStatement',
  'WhileStatement',
  'WithStatement',
])

function pushStatementList(
  statements: readonly EstreeNode[] | undefined,
  pending: EstreeNode[],
): void {
  if (!statements) {
    return
  }
  for (let i = 0, { length } = statements; i < length; i += 1) {
    pending.push(statements[i]!)
  }
}

function pushTryStatementChildren(
  node: StatementContainerNode,
  pending: EstreeNode[],
): void {
  if (node.block) {
    pending.push(node.block)
  }
  if (node.handler?.body) {
    pending.push(node.handler.body)
  }
  if (node.finalizer) {
    pending.push(node.finalizer)
  }
}

function pushSwitchStatementChildren(
  cases: readonly SwitchCaseNode[] | undefined,
  pending: EstreeNode[],
): void {
  if (!cases) {
    return
  }
  for (let i = 0, { length } = cases; i < length; i += 1) {
    pushStatementList(cases[i]?.consequent, pending)
  }
}

function pushChildStatements(
  node: StatementContainerNode,
  pending: EstreeNode[],
): void {
  if (node.type === 'BlockStatement' || node.type === 'StaticBlock') {
    if (Array.isArray(node.body)) {
      pushStatementList(node.body, pending)
    }
    return
  }
  if (node.type === 'TryStatement') {
    pushTryStatementChildren(node, pending)
    return
  }
  if (node.type === 'SwitchStatement') {
    pushSwitchStatementChildren(node.cases, pending)
    return
  }
  if (
    SINGLE_BODY_STATEMENT_TYPES.has(node.type) &&
    node.body &&
    !Array.isArray(node.body)
  ) {
    pending.push(node.body)
  }
}

function hasEntryGuardInStatements(body: readonly EstreeNode[]): boolean {
  const pending: EstreeNode[] = [...body]
  while (pending.length > 0) {
    const node = pending.pop()!
    if (node.type === 'IfStatement') {
      if (node.test !== undefined && isEntryGuardCondition(node.test)) {
        return true
      }
      continue
    }
    if (node.type === 'ExpressionStatement') {
      if (
        (node.expression && shortCircuitGuardAction(node.expression)) ||
        runMainCallOf(node)
      ) {
        return true
      }
      continue
    }
    pushChildStatements(node as StatementContainerNode, pending)
  }
  return false
}

export function mayContainEntrySyntax(text: string): boolean {
  return (
    text.includes('main') ||
    text.includes('Main') ||
    text.includes('argv') ||
    text.includes('\\u')
  )
}

export function isEntryScriptParseable(text: string): boolean {
  return parseSync('entry.mts', text, ENTRY_PARSE_OPTIONS).errors.length === 0
}

export function inspectEntryScriptSyntax(text: string): {
  hasEntryGuard: boolean
  parseable: boolean
  runsOnImport: boolean
} {
  const parsed = parseSync('entry.mts', text, ENTRY_PARSE_OPTIONS)
  if (parsed.errors.length > 0) {
    return {
      hasEntryGuard: false,
      parseable: false,
      runsOnImport: false,
    }
  }
  if (!mayContainEntrySyntax(text)) {
    return {
      hasEntryGuard: false,
      parseable: true,
      runsOnImport: false,
    }
  }
  const program = parsed.program as unknown as EstreeNode
  const body = Array.isArray(program.body) ? program.body : []
  return {
    hasEntryGuard: hasEntryGuardInStatements(body),
    parseable: true,
    runsOnImport: topLevelRunsPipeline(body),
  }
}
