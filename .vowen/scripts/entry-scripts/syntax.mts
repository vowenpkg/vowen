/** @file AST syntax helpers for entry-script self-describe validation. */
import { walkRecursive } from '../../../packages/ai/catalog/hooks/vowen/shared/ast/core.mts'
import type { AcornNode } from '../../../packages/ai/catalog/hooks/vowen/shared/ast/core.mts'
export type SelfDescribeDefect =
  | 'no-run-main'
  | 'no-meta'
  | 'runs-on-import'
  | 'no-json'
export interface EstreeNode {
  readonly type: string
  readonly name?: string | undefined
  readonly body?: readonly EstreeNode[] | EstreeNode | undefined
  readonly test?: EstreeNode | undefined
  readonly consequent?: EstreeNode | undefined
  readonly expression?: EstreeNode | undefined
  readonly callee?: EstreeNode | undefined
  readonly arguments?: readonly EstreeNode[] | undefined
  readonly object?: EstreeNode | undefined
  readonly property?: EstreeNode | undefined
  readonly argument?: EstreeNode | undefined
  readonly left?: EstreeNode | undefined
  readonly right?: EstreeNode | undefined
  readonly operator?: string | undefined
  readonly declaration?: EstreeNode | undefined
  readonly declarations?: readonly EstreeNode[] | undefined
  readonly id?: EstreeNode | undefined
  readonly init?: EstreeNode | undefined
  readonly specifiers?: readonly EstreeNode[] | undefined
  readonly source?: EstreeNode | undefined
  readonly imported?: EstreeNode | undefined
  readonly local?: EstreeNode | undefined
  readonly value?: string | number | undefined
}

export function isMainModuleCall(node: EstreeNode): boolean {
  return (
    node.type === 'CallExpression' &&
    node.callee?.type === 'Identifier' &&
    node.callee.name === 'isMainModule'
  )
}

export function isImportMetaMainMember(node: EstreeNode): boolean {
  return (
    node.type === 'MemberExpression' &&
    node.property?.type === 'Identifier' &&
    node.property.name === 'main' &&
    node.object?.type === 'MetaProperty'
  )
}

function unwrapChain(node: EstreeNode): EstreeNode {
  return node.type === 'ChainExpression' && node.expression
    ? unwrapChain(node.expression)
    : node
}

function isArgvEntry(node: EstreeNode | undefined): boolean {
  if (!node) {
    return false
  }
  const value = unwrapChain(node)
  const argv = value.object
  return (
    value.type === 'MemberExpression' &&
    value.property?.value === 1 &&
    argv?.type === 'MemberExpression' &&
    argv.object?.name === 'process' &&
    argv.property?.name === 'argv'
  )
}

function isScriptFilename(node: EstreeNode | undefined): boolean {
  return typeof node?.value === 'string' && node.value.endsWith('.mts')
}

export function isFilenameEntryGuard(node: EstreeNode): boolean {
  const value = unwrapChain(node)
  if (value.type === 'CallExpression') {
    const callee = value.callee
    return (
      callee?.type === 'MemberExpression' &&
      callee.property?.name === 'endsWith' &&
      isArgvEntry(callee.object) &&
      isScriptFilename(value.arguments?.[0])
    )
  }
  if (
    value.type === 'BinaryExpression' &&
    (value.operator === '==' || value.operator === '===')
  ) {
    return (
      (isArgvEntry(value.left) && isScriptFilename(value.right)) ||
      (isArgvEntry(value.right) && isScriptFilename(value.left))
    )
  }
  return false
}

export function isEntryGuardCondition(node: EstreeNode): boolean {
  if (
    isMainModuleCall(node) ||
    isImportMetaMainMember(node) ||
    isFilenameEntryGuard(node)
  ) {
    return true
  }
  if (node.type === 'BinaryExpression' || node.type === 'LogicalExpression') {
    return (
      (node.left !== undefined && isEntryGuardCondition(node.left)) ||
      (node.right !== undefined && isEntryGuardCondition(node.right))
    )
  }
  if (
    node.type === 'ParenthesizedExpression' ||
    node.type === 'UnaryExpression'
  ) {
    return node.argument !== undefined && isEntryGuardCondition(node.argument)
  }
  return false
}

export function isSharedRunnerName(name: string | undefined): boolean {
  return (
    name === 'runMain' ||
    name === 'runMainAsync' ||
    name === 'runMainMinimal' ||
    name === 'runMainMinimalAsync'
  )
}

export function unwrapRunnerCallWrapper(expr: EstreeNode): EstreeNode {
  if (
    (expr.type === 'UnaryExpression' && expr.operator === 'void') ||
    expr.type === 'AwaitExpression'
  ) {
    if (expr.argument !== undefined) {
      return expr.argument
    }
  }
  return expr
}

export function isRunnerIifeCall(node: EstreeNode): boolean {
  return (
    node.type === 'CallExpression' &&
    (node.callee?.type === 'ArrowFunctionExpression' ||
      node.callee?.type === 'FunctionExpression')
  )
}

export function runMainCallInIifeBody(
  callee: EstreeNode | undefined,
): EstreeNode | undefined {
  const block = callee?.body as EstreeNode | undefined
  if (block?.type !== 'BlockStatement') {
    return undefined
  }
  const statements = (block.body ?? []) as readonly EstreeNode[]
  for (let i = 0, { length } = statements; i < length; i += 1) {
    const found = runMainCallOf(statements[i]!)
    if (found !== undefined) {
      return found
    }
  }
  return undefined
}

export function runMainCallExpr(
  expr: EstreeNode | undefined,
): EstreeNode | undefined {
  if (expr === undefined) {
    return undefined
  }
  const current = unwrapRunnerCallWrapper(expr)
  if (isRunnerIifeCall(current)) {
    return runMainCallInIifeBody(current.callee)
  }
  if (
    current.type === 'CallExpression' &&
    current.callee?.type === 'Identifier' &&
    isSharedRunnerName(current.callee.name)
  ) {
    return current
  }
  return undefined
}

export function runMainCallOf(stmt: EstreeNode): EstreeNode | undefined {
  if (stmt.type !== 'ExpressionStatement' || stmt.expression === undefined) {
    return undefined
  }
  return runMainCallExpr(stmt.expression)
}

export function runMainCallVerdict(
  call: EstreeNode | undefined,
): 'no-run-main' | 'no-meta' | undefined {
  if (call === undefined) {
    return 'no-run-main'
  }
  return (call.arguments?.length ?? 0) >= 2 ? undefined : 'no-meta'
}

export function guardVerdict(
  guard: EstreeNode,
): 'no-run-main' | 'no-meta' | undefined {
  const consequent = guard.consequent
  const body: readonly EstreeNode[] =
    consequent === undefined
      ? []
      : consequent.type === 'BlockStatement' && Array.isArray(consequent.body)
        ? consequent.body
        : [consequent]
  for (const inner of body) {
    const call = runMainCallOf(inner)
    if (call) {
      return runMainCallVerdict(call)
    }
  }
  return 'no-run-main'
}

export function shortCircuitGuardAction(
  expr: EstreeNode,
): EstreeNode | undefined {
  if (expr.type !== 'LogicalExpression' || expr.operator !== '&&') {
    return undefined
  }
  if (expr.left !== undefined && isEntryGuardCondition(expr.left)) {
    return expr.right
  }
  if (expr.right !== undefined && isEntryGuardCondition(expr.right)) {
    return expr.left
  }
  return undefined
}

// The name every vowen entry gives the function holding its work. The
// runs-on-import scan needs it because a file with that defect has no
// `runMain(<fn>, meta)` call to read the pipeline's name from.
const PIPELINE_FN_NAME = 'main'

function unwrapExport(stmt: EstreeNode): EstreeNode {
  return (stmt.type === 'ExportDefaultDeclaration' ||
    stmt.type === 'ExportNamedDeclaration') &&
    stmt.declaration
    ? stmt.declaration
    : stmt
}

export function unwrapPipelineCall(
  node: EstreeNode | undefined,
): EstreeNode | undefined {
  let current = node
  for (;;) {
    if (!current) {
      return undefined
    }
    if (
      (current.type === 'UnaryExpression' && current.operator === 'void') ||
      current.type === 'AwaitExpression'
    ) {
      current = current.argument
      continue
    }
    if (current.type === 'ChainExpression') {
      current = current.expression
      continue
    }
    // `<call>.catch(fn)` / `<call>.then(fn)` — step onto the receiver.
    if (
      current.type === 'CallExpression' &&
      current.callee?.type === 'MemberExpression'
    ) {
      current = current.callee.object
      continue
    }
    return current
  }
}

export function isPipelineInvocation(node: EstreeNode | undefined): boolean {
  const call = unwrapPipelineCall(node)
  return (
    call?.type === 'CallExpression' &&
    call.callee?.type === 'Identifier' &&
    call.callee.name === PIPELINE_FN_NAME
  )
}

function declaresPipeline(stmt: EstreeNode): boolean {
  if (stmt.type === 'FunctionDeclaration') {
    return stmt.id?.name === PIPELINE_FN_NAME
  }
  if (stmt.type === 'VariableDeclaration') {
    for (const decl of stmt.declarations ?? []) {
      if (
        decl.id?.name === PIPELINE_FN_NAME &&
        (decl.init?.type === 'ArrowFunctionExpression' ||
          decl.init?.type === 'FunctionExpression')
      ) {
        return true
      }
    }
  }
  return false
}

function runsPipeline(stmt: EstreeNode): boolean {
  if (stmt.type === 'ExpressionStatement') {
    return isPipelineInvocation(stmt.expression)
  }
  if (stmt.type === 'VariableDeclaration') {
    for (const decl of stmt.declarations ?? []) {
      if (isPipelineInvocation(decl.init)) {
        return true
      }
    }
  }
  return false
}

export function topLevelRunsPipeline(body: readonly EstreeNode[]): boolean {
  let declared = false
  let ran = false
  for (const raw of body) {
    const stmt = unwrapExport(raw)
    if (declaresPipeline(stmt)) {
      declared = true
    }
    if (runsPipeline(stmt)) {
      ran = true
    }
  }
  return declared && ran
}

export function runsPipelineOnImport(text: string): boolean {
  let found = false
  walkRecursive(text, {
    Program(node: AcornNode) {
      const body = (node as unknown as EstreeNode).body
      if (Array.isArray(body)) {
        found = topLevelRunsPipeline(body)
      }
    },
  })
  return found
}

// The walker visitors that make the scan top-level: never calling the
// walker's descend callback prunes the whole subtree inside wasm, so the
// bulk of every file never crosses the wasm→JS boundary.
export function skipSubtree(): void {}

export function hasTopLevelEntryGuard(text: string): boolean {
  let found = false
  walkRecursive(text, {
    ArrowFunctionExpression: skipSubtree,
    ClassDeclaration: skipSubtree,
    ClassExpression: skipSubtree,
    FunctionDeclaration: skipSubtree,
    FunctionExpression: skipSubtree,
    IfStatement(node: AcornNode) {
      const guard = node as unknown as EstreeNode
      if (guard.test !== undefined && isEntryGuardCondition(guard.test)) {
        found = true
      }
    },
    ExpressionStatement(node: AcornNode) {
      const statement = node as unknown as EstreeNode
      if (
        (statement.expression &&
          shortCircuitGuardAction(statement.expression)) ||
        runMainCallOf(statement)
      ) {
        found = true
      }
    },
  })
  return found
}

// The source suffix a `runMain` import must end with to be the shared
// runner. Suffix, not exact match, because a repo root and a vowen member
// checkout put a different number of `../` segments in front of the same
// relative path.
const SHARED_RUN_MAIN_SUFFIX = 'process/main/run.mts'

export function hasShadowedRunMain(text: string): boolean {
  let shadowed = false
  walkRecursive(text, {
    FunctionDeclaration(node: AcornNode) {
      if (isSharedRunnerName((node as unknown as EstreeNode).id?.name)) {
        shadowed = true
      }
    },
    VariableDeclaration(node: AcornNode) {
      const decl = node as unknown as EstreeNode
      for (const d of decl.declarations ?? []) {
        if (isSharedRunnerName(d.id?.name)) {
          shadowed = true
        }
      }
    },
    ImportDeclaration(node: AcornNode) {
      const decl = node as unknown as EstreeNode
      for (const spec of decl.specifiers ?? []) {
        if (!isSharedRunnerName(spec.local?.name)) {
          continue
        }
        const source = decl.source?.value
        if (
          typeof source !== 'string' ||
          !(
            source.endsWith(SHARED_RUN_MAIN_SUFFIX) ||
            source.endsWith('process/bootstrap/run.mts')
          )
        ) {
          shadowed = true
        }
      }
    },
  })
  return shadowed
}
