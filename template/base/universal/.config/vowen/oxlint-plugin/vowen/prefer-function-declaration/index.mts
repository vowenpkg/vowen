/*
 * @file Module-scope function definitions should use `function foo() {}`
 *   declarations, not `const foo = () => {}` or `const foo = function () {}`
 *   expressions. Function declarations hoist, sort cleanly under
 *   `sort-source-methods`, and render with a stable `foo.name` in stack traces
 *   — arrow expressions assigned to `const` lose all three properties (no
 *   hoisting, treated as statements by the sort rule, and `.name` is the
 *   variable name which is fragile across refactors). Style signal that
 *   motivated the rule: across the keel's six surveyed repos, the ratio of
 *   `function` declarations to top-level arrow `const`s is overwhelming —
 *   keel-cli 962:5, keel-lib 842:13, keel-sdk-js 200:6. The arrow
 *   stragglers are drift. Autofix scope, deterministic only:
 *
 *   - `const foo = () => { ... }`, block body → `function foo() { ... }`
 *   - `const foo = (a, b) => expr`, expression body → `function foo(a, b) {
 *     return expr }`
 *   - `const foo = function (a, b) { ... }` → `function foo(a, b) { ... }`
 *   - `const foo = async () => { ... }` → `async function foo() {}`
 *   - `export const foo = () => {}` → `export function foo() {}` (preserves the
 *     export) Skips, report-only, no fix:
 *   - Generator function expressions (`function*`) — autofix needs to insert `*`
 *     after `function` without losing the name, and the construct is rare
 *     enough that the human can do it.
 *   - Destructured / non-Identifier declarators (`const { foo } = ...`, `const
 *     [foo] = ...`).
 *   - Multi-declarator `const foo = ..., bar = ...` — splitting into declarations
 *   - function declarations is messy; the reader should split it manually first.
 *   - Declarations carrying a TS type annotation (`const foo: Handler = () =>
 *     {}`) — the annotation is the contract and would need to migrate to a
 *     `satisfies` or be dropped. Human call.
 *   - Functions that reference `this` — declaration-form `function` has its own
 *     `this`; arrows inherit. Static check: the function body contains the
 *     `this` keyword anywhere.
 *   - Functions inside non-Program scopes (loops, conditionals, etc.) — only the
 *     top-level, Program body, shape is rewritten.
 */

import { getAstChildren } from '../../lib/ast-children.mts'
import type { AstNode, RuleContext, RuleFixer } from '../../lib/rule-types.mts'
import { isLockstepMirror } from '../../lib/lockstep-mirror.mts'

const SKIP_TYPE_ANNOTATION = true

// Inline child-list keys we know the ESTree shape uses. Skip `parent` and
// other navigational back-refs — anything that's not a structural child of the
// function body.

/**
 * @type {import('eslint').Rule.RuleModule}
 */
const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Module-scope functions should use `function foo() {}` declarations instead of `const foo = () => ...` / `const foo = function () {}`.',
      category: 'Stylistic Issues',
      recommended: true,
    },
    fixable: 'code',
    messages: {
      preferFunctionDeclaration:
        'Module-scope `{{name}}` should be a `function` declaration, not an arrow/expression.',
      preferFunctionDeclarationNoFix:
        'Module-scope `{{name}}` should be a `function` declaration; autofix unsafe, rewrite manually.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    // Verbatim upstream mirrors keep upstream's shape; see lib/lockstep-mirror.mts.
    if (isLockstepMirror(context)) {
      return {}
    }
    const sourceCode = context.getSourceCode
      ? context.getSourceCode()
      : context.sourceCode

    return {
      VariableDeclaration(node: AstNode<'VariableDeclaration'>) {
        if (!isModuleScopeDeclaration(node)) {
          return
        }
        const match = matchFunctionValuedConst(node)
        if (!match) {
          return
        }
        const { decl, init, name } = match
        if (!init.body) {
          return
        }

        // Generators, annotated declarators, and `this`-referencing arrows all
        // report without a fix; see isFunctionDeclarationFixUnsafe.
        if (isFunctionDeclarationFixUnsafe(decl, init, sourceCode)) {
          context.report({
            node: decl.id,
            messageId: 'preferFunctionDeclarationNoFix',
            data: { name },
          })
          return
        }

        context.report({
          node: decl.id,
          messageId: 'preferFunctionDeclaration',
          data: { name },
          fix(fixer: RuleFixer) {
            const asyncPrefix = init.async ? 'async ' : ''
            const params = init.params
              .map(p => sourceCode.getText(p))
              .join(', ')
            let body
            if (init.body!.type === 'BlockStatement') {
              body = sourceCode.getText(init.body)
            } else {
              // Expression body — wrap in a block with `return`.
              body = `{\n  return ${sourceCode.getText(init.body)}\n}`
            }
            const replacement = `${asyncPrefix}function ${name}(${params}) ${body}`
            // Replace the whole VariableDeclaration node (which
            // includes the trailing semicolon if any — the
            // declaration form doesn't take one but oxfmt will
            // normalize on the next pass).
            return fixer.replaceText(node, replacement)
          },
        })
      },
    }
  },
}

/**
 * Nested function-like nodes bind their own `this`, so a `this` inside one
 * does not belong to the function being rewritten.
 */
function bindsOwnThis(item: AstNode): boolean {
  return (
    item.type === 'FunctionDeclaration' || item.type === 'FunctionExpression'
  )
}

/**
 * Push a node's structural children onto the `referencesThis` work queue.
 */
function enqueueStructuralChildren(
  queue: AstNode[],
  item: AstNode,
  sourceCode: RuleContext['sourceCode'],
): void {
  queue.push(...getAstChildren(item, sourceCode))
}

/**
 * Report-only shapes: generator function expressions (autofix would drop the
 * `*`), declarators carrying a TS type annotation (the annotation needs
 * migration), and arrows whose body references `this` (declaration form binds
 * its own `this`, so the rewrite would change semantics).
 */
function isFunctionDeclarationFixUnsafe(
  decl: AstNode<'VariableDeclarator'>,
  init: AstNode<
    | 'ArrowFunctionExpression'
    | 'FunctionExpression'
    | 'FunctionDeclaration'
    | 'TSDeclareFunction'
    | 'TSEmptyBodyFunctionExpression'
  >,
  sourceCode: RuleContext['sourceCode'],
): boolean {
  return Boolean(
    (init.type === 'FunctionExpression' && init.generator) ||
    (SKIP_TYPE_ANNOTATION &&
      'typeAnnotation' in decl.id &&
      decl.id.typeAnnotation) ||
    (init.type === 'ArrowFunctionExpression' &&
      referencesThis(init, sourceCode)),
  )
}

/**
 * True for a declaration in the Program body, or an `export const ...` whose
 * parent is the Program body.
 */
function isModuleScopeDeclaration(node: AstNode): boolean {
  const parent = node.parent
  return Boolean(
    (parent && parent.type === 'Program') ||
    (parent &&
      (parent.type === 'ExportDefaultDeclaration' ||
        parent.type === 'ExportNamedDeclaration') &&
      parent.parent &&
      parent.parent.type === 'Program'),
  )
}

/**
 * Narrow a declaration to the single rewritable shape: one `const` declarator
 * with an Identifier id and an arrow/function-expression initializer.
 */
function matchFunctionValuedConst(node: AstNode<'VariableDeclaration'>):
  | {
      decl: AstNode<'VariableDeclarator'>
      init: AstNode<
        | 'ArrowFunctionExpression'
        | 'FunctionExpression'
        | 'FunctionDeclaration'
        | 'TSDeclareFunction'
        | 'TSEmptyBodyFunctionExpression'
      >
      name: string
    }
  | undefined {
  if (node.kind !== 'const') {
    return undefined
  }
  if (node.declarations.length !== 1) {
    return undefined
  }
  const decl = node.declarations[0]!
  if (!decl.id || decl.id.type !== 'Identifier') {
    return undefined
  }
  if (!decl.init) {
    return undefined
  }
  const init = decl.init
  if (
    init.type !== 'ArrowFunctionExpression' &&
    init.type !== 'FunctionExpression'
  ) {
    return undefined
  }
  return { decl, init, name: decl.id.name }
}

/**
 * Walk the function body iteratively looking for a `ThisExpression`.
 *
 * Serializing the AST with JSON.stringify + a regex on `\bthis\b` does not
 * work here: oxlint's AST nodes can carry back-references (parent, scope,
 * type-arg back-pointers from the TS plugin) via getters that return fresh
 * wrapper objects. A WeakSet de-cycle keyed on object identity misses those
 * cases — the seen-check returns false and JSON.stringify hits the limit and
 * throws
 * "Converting circular structure to JSON," crashing the rule. The AST walk
 * avoids serialization entirely: each visit checks the node's `type` and pushes
 * child nodes onto a work queue. Identity- based seen-set still de-cycles for
 * safety, this time without paying the cost of stringification.
 */
function referencesThis(
  node: AstNode<'ArrowFunctionExpression'>,
  sourceCode: RuleContext['sourceCode'],
) {
  if (!node.body) {
    return false
  }
  const seen = new WeakSet()
  const queue: AstNode[] = [node.body]

  while (queue.length > 0) {
    const item = queue.pop()
    if (item === null || item === undefined) {
      continue
    }
    if (typeof item !== 'object') {
      continue
    }
    if (seen.has(item)) {
      continue
    }
    seen.add(item)
    if ('type' in item && item.type === 'ThisExpression') {
      return true
    }
    if ('type' in item && bindsOwnThis(item)) {
      continue
    }
    enqueueStructuralChildren(queue, item, sourceCode)
  }
  return false
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line keel/no-default-export -- oxlint plugin contract
export default rule
