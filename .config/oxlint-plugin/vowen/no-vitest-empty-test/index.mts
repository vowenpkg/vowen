import { getAstChildren } from '../../lib/ast-children.mts'
/**
 * @file Flag a test case (`it` / `test`) whose body contains NO assertion. A
 *   test with no `expect(...)`, or recognized assertion helper, passes
 *   vacuously — it proves nothing but shows green, the worst kind of false
 *   confidence. The vowen survey found a placeholder `expect(true).toBe(true)`
 *   shape used to satisfy "needs an assertion"; this rule is the reason to
 *   delete such placeholders rather than add them. Recognized assertions:
 *   `expect(...)`, `expect.<x>(...)` (e.g. `expect.assertions`), `assert(...)`,
 *   and `vi.*`-spy assertions are NOT counted (a spy call alone isn't an
 *   assertion — it must reach an `expect`). A test that only calls another
 *   function which asserts internally can't be seen statically; for those, add
 *   an inline `expect` or an `// eslint-disable-next-line`. Scope: `*.test.*`.
 *   Report-only. Ported from `@vitest/eslint-plugin`'s `expect-expect`, on
 *   lib/vitest-fn-call.mts.
 */

import { TEST_FILE_RE } from '../../lib/test-file.mts'
import {
  classifyVitestCall,
  collectVitestNames,
} from '../../lib/vitest-fn-call.mts'

import type { AstNode, RuleContext } from '../../lib/rule/types.mts'

// Root identifiers that count as an assertion when called.
const ASSERTION_ROOTS: ReadonlySet<string> = new Set(['assert', 'expect'])

function containsAssertion(
  node: AstNode,
  sourceCode: RuleContext['sourceCode'],
): boolean {
  if (isAssertionCall(node)) {
    return true
  }
  return getAstChildren(node, sourceCode).some(child =>
    containsAssertion(child, sourceCode),
  )
}

// Root a call's callee chain to an identifier and decide if it asserts.
function isAssertionCall(node: AstNode): boolean {
  if (node.type !== 'CallExpression') {
    return false
  }
  let cur: AstNode | undefined = node.callee
  while (cur) {
    if (cur.type === 'Identifier') {
      // `expect(...)` / `assert(...)`, OR a camelCase assertion helper named
      // `expect<Upper>` / `assert<Upper>` (e.g. `expectLiteralRoundtrip`,
      // `assertValidShape`) — a vowen convention for reusable assertions that
      // wrap `expect` internally. The helper itself is linted, so treating a
      // call to it as an assertion is sound, not a coverage dodge.
      return (
        ASSERTION_ROOTS.has(cur.name) ||
        /^(?:assert|expect)[A-Z]/.test(cur.name)
      )
    }
    if (cur.type === 'MemberExpression') {
      cur = cur.object
      continue
    }
    if (cur.type === 'CallExpression') {
      cur = cur.callee
      continue
    }
    break
  }
  return false
}

// The callback function argument of a test call, or undefined.
function testCallback(
  node: AstNode,
):
  | Extract<
      AstNode<'CallExpression'>['arguments'][number],
      { params: unknown[] }
    >
  | undefined {
  if (node.type !== 'CallExpression' || !Array.isArray(node.arguments)) {
    return undefined
  }
  for (let i = 0, { length } = node.arguments; i < length; i += 1) {
    const arg = node.arguments[i]
    if (
      arg?.type === 'ArrowFunctionExpression' ||
      arg?.type === 'FunctionExpression'
    ) {
      return arg
    }
  }
  return undefined
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow a test case with no assertion — a test with no expect(...) passes vacuously.',
      category: 'Possible Errors',
      recommended: true,
    },
    messages: {
      noAssertion:
        'Test `{{ title }}` has no assertion; add an `expect(...)` or delete the test.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    const filename = context.filename ?? context.getFilename?.() ?? ''
    if (!TEST_FILE_RE.test(filename)) {
      return {}
    }
    let names: Map<string, string> | undefined
    let fromVitestImport: Set<string> | undefined
    // Stand down entirely on files that import from node:test — those `it`
    // tests assert via `throw`, not `expect`, so "no expect" is not a defect.
    let disabled = false
    return {
      Program(program: AstNode<'Program'>) {
        const collected = collectVitestNames(program)
        names = collected.names
        fromVitestImport = collected.fromVitestImport
        disabled = collected.importsNodeTest
      },
      CallExpression(node: AstNode<'CallExpression'>) {
        if (!names || disabled) {
          return
        }
        const call = classifyVitestCall(node, names)
        if (!call || call.kind !== 'test') {
          return
        }
        // Only flag tests whose `it`/`test` binding was actually imported from
        // 'vitest' — a globals-fallback match could be another runner's `it`
        // that legitimately asserts without `expect`.
        if (!fromVitestImport?.has(call.localChain[0]!)) {
          return
        }
        // `.todo` / `.skip` cases legitimately have no body assertion.
        if (
          call.modifiers.includes('todo') ||
          call.modifiers.includes('skip')
        ) {
          return
        }
        const cb = testCallback(node)
        if (!cb?.body) {
          return
        }
        if (!containsAssertion(cb.body, context.sourceCode)) {
          const titleArg = node.arguments?.[0] as AstNode | undefined
          const title =
            titleArg?.type === 'Literal' ? String(titleArg.value) : '<dynamic>'
          context.report({
            node,
            messageId: 'noAssertion',
            data: { title },
          })
        }
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
