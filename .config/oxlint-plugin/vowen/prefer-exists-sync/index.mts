/*
 * @file Per CLAUDE.md "File existence" rule: use `existsSync` from `node:fs`.
 *   Never `fs.access` / `fs.stat`-for-existence / async `fileExists` wrapper.
 *   Detects:
 *
 *   - `fs.access(...)` / `fs.accessSync(...)` / `fs.promises.access(...)`
 *   - `fs.stat(...)` / `fs.statSync(...)` / `fs.promises.stat(...)` when the
 *     result is being used in a boolean / try-catch context (a strong signal of
 *     "is it there"). Direct reads of Stats metadata remain stat calls.
 *   - Custom wrappers: `fileExists(p)` / `pathExists(p)` / `isFile(p)` /
 *     `isDir(p)`. Autofix scope:
 *   - **Deterministic**:
 *     - custom wrappers (`fileExists(p)` / `pathExists(p)` / `isFile(p)` /
 *       `isDir(p)`) are rewritten to `existsSync(p)` with `existsSync`
 *       imported from `node:fs`;
 *     - idiomatic `try { await fs.access(p); return true } catch { return
 *       false }` and `try { fs.accessSync(p); return true } catch { return
 *       false }` blocks (without `finally`) rewrite to `return existsSync(p)`;
 *     - awaited or async-returned `fs.access(p).then(() => true, () => false)`
 *       / `.then(() => true).catch(() => false)` chains rewrite to
 *       `existsSync(p)`.
 *   - **AI-handled** (Step 4 of `pnpm run fix`): non-idiomatic `fs.access` /
 *     `fs.stat` rewrites (e.g. unawaited Promise<boolean> helpers, multi-step
 *     try/catch control flow, or stat calls whose metadata usage needs human/AI
 *     verification).
 */

import {
  appendImportFixes,
  summarizeImportTarget,
} from '../../shared/inject-import.mts'
import { makeBypassChecker } from '../../lib/comment/markers.mts'

import type {
  AstNode,
  RuleContext,
  RuleFixer,
  RuleScope,
} from '../../lib/rule/types.mts'

const ACCESS_METHODS = new Set(['access', 'accessSync'])
const STAT_METHODS = new Set(['lstat', 'lstatSync', 'stat', 'statSync'])
const STAT_METADATA = new Set([
  'atime',
  'atimeMs',
  'atimeNs',
  'birthtime',
  'birthtimeMs',
  'birthtimeNs',
  'blksize',
  'blocks',
  'ctime',
  'ctimeMs',
  'ctimeNs',
  'dev',
  'gid',
  'ino',
  'isBlockDevice',
  'isCharacterDevice',
  'isDirectory',
  'isFIFO',
  'isFile',
  'isVowen',
  'isSymbolicLink',
  'mode',
  'mtime',
  'mtimeMs',
  'mtimeNs',
  'nlink',
  'rdev',
  'size',
  'uid',
])

function readsStatMetadata(result: AstNode): boolean {
  const access = result.parent
  if (access?.type !== 'MemberExpression' || access.object !== result) {
    return false
  }
  const property = access.property
  const name =
    !access.computed && property.type === 'Identifier'
      ? property.name
      : property.type === 'Literal' && typeof property.value === 'string'
        ? property.value
        : undefined
  return name !== undefined && STAT_METADATA.has(name)
}

function consumesStatMetadata(
  node: AstNode<'CallExpression'>,
  context: RuleContext,
): boolean {
  const result = node.parent?.type === 'AwaitExpression' ? node.parent : node
  if (readsStatMetadata(result)) {
    return true
  }
  const declaration = result.parent
  if (
    declaration?.type !== 'VariableDeclarator' ||
    declaration.init !== result ||
    declaration.id.type !== 'Identifier' ||
    declaration.parent?.type !== 'VariableDeclaration' ||
    declaration.parent.kind !== 'const'
  ) {
    return false
  }
  const binding = context.sourceCode.getDeclaredVariables(declaration)[0]
  return (
    binding?.references.some(reference =>
      readsStatMetadata(reference.identifier),
    ) ?? false
  )
}

const WRAPPER_NAMES = new Set(['fileExists', 'isDir', 'isFile', 'pathExists'])

const EXISTS_SYNC_IMPORT_LINE = "import { existsSync } from 'node:fs'"

function isBooleanLiteral(node: AstNode | undefined, value: boolean): boolean {
  return node?.type === 'Literal' && node.value === value
}

function isReturnBoolean(stmt: AstNode | undefined, value: boolean): boolean {
  return (
    stmt?.type === 'ReturnStatement' && isBooleanLiteral(stmt.argument, value)
  )
}

function isBoolArrow(node: AstNode | undefined, value: boolean): boolean {
  if (node?.type !== 'ArrowFunctionExpression') {
    return false
  }
  if (isBooleanLiteral(node.body, value)) {
    return true
  }
  return (
    node.body?.type === 'BlockStatement' &&
    node.body.body.length === 1 &&
    isReturnBoolean(node.body.body[0], value)
  )
}

function isMethodCallOn(
  obj: AstNode,
  methodName: string,
): AstNode<'CallExpression'> | undefined {
  const member = obj.parent
  if (
    member?.type !== 'MemberExpression' ||
    member.object !== obj ||
    member.computed ||
    member.property.type !== 'Identifier' ||
    member.property.name !== methodName
  ) {
    return undefined
  }
  const call = member.parent
  return call?.type === 'CallExpression' && call.callee === member
    ? call
    : undefined
}

function isSingleReturnCatch(tryStmt: AstNode<'TryStatement'>): boolean {
  if (tryStmt.finalizer || !tryStmt.handler) {
    return false
  }
  const catchBody = tryStmt.handler.body.body
  return catchBody.length === 1 && isReturnBoolean(catchBody[0], false)
}

function enclosingTryBlock(
  exprStmt: AstNode | undefined,
):
  | { tryBlock: AstNode<'BlockStatement'>; tryStmt: AstNode<'TryStatement'> }
  | undefined {
  if (exprStmt?.type !== 'ExpressionStatement') {
    return undefined
  }
  const tryBlock = exprStmt.parent
  const tryStmt = tryBlock?.parent
  if (
    tryBlock?.type !== 'BlockStatement' ||
    tryStmt?.type !== 'TryStatement' ||
    tryStmt.block !== tryBlock
  ) {
    return undefined
  }
  return { tryBlock, tryStmt }
}

function isInsideAsyncFunction(node: AstNode): boolean {
  let current: AstNode | null | undefined = node.parent
  while (current) {
    if (
      current.type === 'FunctionDeclaration' ||
      current.type === 'FunctionExpression' ||
      current.type === 'ArrowFunctionExpression'
    ) {
      return current.async === true
    }
    current = current.parent
  }
  return false
}

function isReturnedFromAsyncFunction(node: AstNode): boolean {
  const parent = node.parent
  if (parent?.type === 'ArrowFunctionExpression' && parent.body === node) {
    return parent.async === true
  }
  if (parent?.type === 'ReturnStatement' && parent.argument === node) {
    return isInsideAsyncFunction(parent)
  }
  return false
}

function importsExistsSyncFromNodeFs(program: AstNode<'Program'>): boolean {
  for (const stmt of program.body) {
    if (
      stmt.type !== 'ImportDeclaration' ||
      stmt.importKind === 'type' ||
      stmt.source?.value !== 'node:fs'
    ) {
      continue
    }
    for (const spec of stmt.specifiers) {
      if (
        spec.type === 'ImportSpecifier' &&
        spec.importKind !== 'type' &&
        spec.imported.type === 'Identifier' &&
        spec.imported.name === 'existsSync' &&
        spec.local.name === 'existsSync'
      ) {
        return true
      }
    }
  }
  return false
}

function isExistsSyncShadowedLocally(
  sourceCode: RuleContext['sourceCode'],
  node: AstNode,
): boolean {
  let scope: RuleScope | null | undefined = sourceCode.getScope?.(node)
  while (scope && scope.type !== 'module' && scope.type !== 'global') {
    if (scope.set?.has('existsSync')) {
      return true
    }
    scope = scope.upper
  }
  return false
}

function matchTryCatchAccess(
  callNode: AstNode<'CallExpression'>,
  method: string,
): AstNode<'TryStatement'> | undefined {
  const isAwaited = callNode.parent?.type === 'AwaitExpression'
  if (method === 'access' && !isAwaited) {
    return undefined
  }
  if (method === 'accessSync' && isAwaited) {
    return undefined
  }
  const expr = isAwaited ? callNode.parent : callNode
  const found = enclosingTryBlock(expr.parent)
  if (
    !found ||
    found.tryBlock.body.length !== 2 ||
    found.tryBlock.body[0] !== expr.parent ||
    !isReturnBoolean(found.tryBlock.body[1], true)
  ) {
    return undefined
  }
  return isSingleReturnCatch(found.tryStmt) ? found.tryStmt : undefined
}

function matchPromiseChainAccess(
  callNode: AstNode<'CallExpression'>,
): AstNode | undefined {
  const thenCall = isMethodCallOn(callNode, 'then')
  if (!thenCall || !isBoolArrow(thenCall.arguments[0], true)) {
    return undefined
  }
  let chainNode: AstNode | undefined
  if (
    thenCall.arguments.length === 2 &&
    isBoolArrow(thenCall.arguments[1], false)
  ) {
    chainNode = thenCall
  } else if (thenCall.arguments.length === 1) {
    const catchCall = isMethodCallOn(thenCall, 'catch')
    if (
      catchCall &&
      catchCall.arguments.length === 1 &&
      isBoolArrow(catchCall.arguments[0], false)
    ) {
      chainNode = catchCall
    }
  }
  if (!chainNode) {
    return undefined
  }
  // Only autofix when the expression already evaluates to `boolean` (awaited)
  // or is returned directly from an `async` function (which wraps the sync
  // boolean back into `Promise<boolean>`). Unawaited Promise<boolean> values
  // stay report-only so caller types and `.then()` chains are never broken.
  if (chainNode.parent?.type === 'AwaitExpression') {
    return chainNode.parent
  }
  return isReturnedFromAsyncFunction(chainNode) ? chainNode : undefined
}

/**
 * @type {import('eslint').Rule.RuleModule}
 */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Prefer existsSync from node:fs over fs.access / fs.stat-for-existence / async fileExists wrapper.',
      category: 'Best Practices',
      recommended: true,
    },
    fixable: 'code',
    messages: {
      access:
        'fs.{{method}}() throws on missing files; use existsSync from node:fs for existence checks.',
      stat: 'fs.{{method}}() — use existsSync when only existence matters; keep stat for metadata.',
      fileExists:
        'Custom `{{name}}` wrapper — use existsSync from node:fs directly.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    const hasStatBypass = makeBypassChecker(context, 'vowen/prefer-exists-sync')
    const sourceCode = context.getSourceCode
      ? context.getSourceCode()
      : context.sourceCode

    let summary: ReturnType<typeof summarizeImportTarget> | undefined
    let hasNodeFsExistsSync: boolean | undefined

    function ensureSummary() {
      if (summary) {
        return summary
      }
      // Pass localName + 'node:fs' so an existing `node:fs` import widens in
      // place instead of duplicating, and a local non-node:fs `existsSync`
      // binding is detected.
      summary = summarizeImportTarget(
        sourceCode.ast,
        'existsSync',
        'existsSync',
        'node:fs',
      )
      hasNodeFsExistsSync = importsExistsSyncFromNodeFs(sourceCode.ast)
      return summary
    }

    function canUseExistsSync(node: AstNode): boolean {
      const s = ensureSummary()
      if (s.hasLocal && !hasNodeFsExistsSync) {
        return false
      }
      return !isExistsSyncShadowedLocally(sourceCode, node)
    }

    function calleeMethodName(callee: AstNode): string | undefined {
      if (callee.type !== 'MemberExpression') {
        return undefined
      }
      if (callee.property.type !== 'Identifier') {
        return undefined
      }
      return callee.property.name
    }

    /**
     * Wrappers are only fixable when: - exactly 1 argument (matches existsSync
     * arity) - argument is not a SpreadElement.
     *
     * The call is often wrapped in `await` — that's fine. Replacing `await
     * fileExists(p)` with `existsSync(p)`, no await, is the intended rewrite;
     * existsSync is sync and the surrounding `await` collapses to a no-op on a
     * non-promise value.
     */
    function isFixableWrapperCall(node: AstNode<'CallExpression'>) {
      if (node.arguments.length !== 1) {
        return false
      }
      if (node.arguments[0]!.type === 'SpreadElement') {
        return false
      }
      return true
    }

    function reportAccessCall(
      node: AstNode<'CallExpression'>,
      method: string,
    ): void {
      const singlePathArg = isFixableWrapperCall(node)
      const tryTarget = singlePathArg
        ? matchTryCatchAccess(node, method)
        : undefined
      const fixTarget =
        tryTarget ?? (singlePathArg ? matchPromiseChainAccess(node) : undefined)
      if (fixTarget && canUseExistsSync(node)) {
        const s = ensureSummary()
        const argText = sourceCode.getText(node.arguments[0])
        const replacement = tryTarget
          ? `return existsSync(${argText})`
          : `existsSync(${argText})`
        context.report({
          node,
          messageId: 'access',
          data: { method },
          fix(fixer: RuleFixer) {
            return [
              fixer.replaceText(fixTarget, replacement),
              ...appendImportFixes(
                s,
                fixer,
                EXISTS_SYNC_IMPORT_LINE,
                undefined,
                'existsSync',
              ),
            ]
          },
        })
        return
      }
      context.report({ node, messageId: 'access', data: { method } })
    }

    return {
      CallExpression(node: AstNode<'CallExpression'>) {
        const method = calleeMethodName(node.callee)
        if (!method) {
          // Direct call: `await fileExists(p)` — flag known wrapper
          // names and autofix to `existsSync(p)`.
          if (
            node.callee.type === 'Identifier' &&
            WRAPPER_NAMES.has(node.callee.name)
          ) {
            const name = node.callee.name
            if (!isFixableWrapperCall(node) || !canUseExistsSync(node)) {
              context.report({
                node,
                messageId: 'fileExists',
                data: { name },
              })
              return
            }

            const s = ensureSummary()
            const argText = sourceCode.getText(node.arguments[0])

            context.report({
              node,
              messageId: 'fileExists',
              data: { name },
              fix(fixer: RuleFixer) {
                // Replace just the callee identifier — preserve
                // arg text + parens. `await`, if present, becomes a
                // no-op against a sync boolean return; safe to leave.
                return [
                  fixer.replaceText(node, `existsSync(${argText})`),
                  ...appendImportFixes(
                    s,
                    fixer,
                    EXISTS_SYNC_IMPORT_LINE,
                    undefined,
                    'existsSync',
                  ),
                ]
              },
            })
          }
          return
        }

        if (ACCESS_METHODS.has(method)) {
          reportAccessCall(node, method)
        } else if (
          STAT_METHODS.has(method) &&
          !hasStatBypass(node) &&
          !consumesStatMetadata(node, context)
        ) {
          context.report({
            node,
            messageId: 'stat',
            data: { method },
          })
        }
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
