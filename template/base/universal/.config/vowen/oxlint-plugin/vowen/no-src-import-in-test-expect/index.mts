import { getAstChildren } from '../../lib/ast-children.mts'
/**
 * @file In a test file, a lib utility imported from the local `src/` tree must
 *   not be used as a TOOL inside `expect(...)`, to build the expected value.
 *   Doing so validates `src` against itself: if the utility has a bug, the API
 *   output AND the expected value are wrong the same way, so the assertion
 *   still passes and the bug hides. The system-under-test legitimately imports
 *   from `src/` — this rule does NOT object to that. It only fires when a
 *   `src/`-imported binding appears inside an `expect(...)` argument, where the
 *   trustworthy reference is the PUBLISHED snapshot via the `-stable` alias
 *   (`@fleet/<pkg>-stable/<subpath>`). Concrete incident (keel-lib,
 *   2026-05-27): `dlx/detect.test.mts` imported `normalizePath` from
 *   `../../../src/paths/normalize` and used it as
 *   `expect(result.packageJsonPath).toBe(normalizePath(join(...)))`. The
 *   pre-existing `prefer-stable-self-import` rule missed it twice: it skips
 *   test files, and it only flags bare package-name imports, not relative
 *   `src/` paths. Scope: files matching `*.test.*`. A binding is flagged only
 *   when it (a) is imported from a relative specifier whose path lands under a
 *   `src/` segment, and (b) appears as an identifier inside an `expect(...)`
 *   call's arguments. Report-only — the `-stable` package name varies per repo,
 *   so the rewrite is left to the author (replace the relative `src/` path with
 *   `@fleet/<pkg>-stable/<subpath>`).
 */

import { TEST_FILE_RE } from '../../lib/test-file.mts'

import type { AstNode, RuleContext } from '../../lib/rule-types.mts'

// A relative specifier that points into a `src/` tree: `./src/x`,
// `../src/x`, `../../../src/paths/normalize`, etc.
const SRC_RELATIVE_RE = /^\.\.?\/(?:[^'"]*\/)?src\//

// Does this CallExpression callee root back to the `expect` identifier?
// Covers `expect(x)`, `expect(x).toBe(...)`, `expect(x).not.toBe(...)`.
function calleeRootsAtExpect(callee: AstNode | undefined): boolean {
  let cur: AstNode | undefined = callee
  while (cur) {
    if (cur.type === 'Identifier') {
      return cur.name === 'expect'
    }
    if (cur.type === 'MemberExpression') {
      cur = cur.object
      continue
    }
    if (cur.type === 'CallExpression') {
      cur = cur.callee
      continue
    }
    return false
  }
  return false
}

// Is this CallExpression the inner `expect(<actual>)` call itself (callee is the
// bare `expect` identifier)? Its argument is the system-under-test / actual
// value, which legitimately comes from `src/` — never flag it.
function isExpectActualCall(node: AstNode): boolean {
  return (
    node.type === 'CallExpression' &&
    node.callee?.type === 'Identifier' &&
    node.callee.name === 'expect'
  )
}

// Matchers whose argument is a class/constructor reference for an identity
// check, not a built expected value. The src class MUST be used here so
// `instanceof` holds (the -stable alias is a different module instance).
const CLASS_IDENTITY_MATCHERS = new Set([
  'rejects',
  'toBeInstanceOf',
  'toThrow',
  'toThrowError',
])

// Given an `expect(...).<matcher>(...)` chain node, return the matcher name
// (`toBe`, `toThrow`, …) if the call is the matcher invocation, else undefined.
function matcherName(node: AstNode): string | undefined {
  if (
    node.type === 'CallExpression' &&
    node.callee?.type === 'MemberExpression' &&
    !node.callee.computed &&
    node.callee.property?.type === 'Identifier'
  ) {
    return node.callee.property.name
  }
  return undefined
}

/**
 * True when an AST property holds source bookkeeping rather than a child node.
 */
function isPrototypeReference(node: AstNode): boolean {
  return (
    node.type === 'MemberExpression' &&
    !node.computed &&
    node.property.type === 'Identifier' &&
    node.property.name === 'prototype'
  )
}

// Collect every Identifier name used in a value position within `node`'s
// subtree. Skips non-computed member property names (`.foo`) and object
// literal keys, which aren't real references to a binding.
function collectValueIdentifiers(
  node: AstNode,
  out: Set<string>,
  sourceCode: RuleContext['sourceCode'],
): void {
  if (isPrototypeReference(node)) {
    return
  }
  if (node.type === 'Identifier') {
    out.add(node.name)
    return
  }
  for (const child of getAstChildren(node, sourceCode)) {
    if (
      node.type === 'MemberExpression' &&
      !node.computed &&
      child === node.property
    ) {
      continue
    }
    if (node.type === 'Property' && !node.computed && child === node.key) {
      continue
    }
    collectValueIdentifiers(child, out, sourceCode)
  }
}

/**
 * Every identifier used in a value position across a matcher call's arguments.
 */
function valueIdentifiersInArguments(
  args: readonly AstNode[],
  sourceCode: RuleContext['sourceCode'],
): Set<string> {
  const used = new Set<string>()
  for (let i = 0, { length } = args; i < length; i += 1) {
    collectValueIdentifiers(args[i]!, used, sourceCode)
  }
  return used
}

/**
 * True when `node` is the MATCHER invocation of an expect chain, the call whose
 * argument builds the EXPECTED value: `expect(actual).toBe(<expected>)`. The
 * inner `expect(actual)` call is excluded — its argument is the system under
 * test — as are class-identity matchers, whose argument must be the src class
 * so `instanceof` holds.
 */
function isExpectedValueMatcherCall(
  node: AstNode,
): node is AstNode<'CallExpression'> {
  return (
    node.type === 'CallExpression' &&
    calleeRootsAtExpect(node.callee) &&
    !isExpectActualCall(node) &&
    !CLASS_IDENTITY_MATCHERS.has(matcherName(node) ?? '') &&
    Array.isArray(node.arguments)
  )
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'In tests, a src/-imported utility used inside expect(...) must come from the -stable alias, not local src/ (else the test validates src against itself).',
      category: 'Best Practices',
      recommended: true,
    },
    messages: {
      srcToolInExpect:
        '`{{name}}` is imported from src/ and used in `expect(...)`; import it from the `-stable` alias instead.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    const filename = context.filename ?? context.getFilename?.() ?? ''
    if (!TEST_FILE_RE.test(filename)) {
      return {}
    }

    return {
      Program(program: AstNode<'Program'>) {
        // 1. Collect bindings imported from a relative `src/` specifier.
        const srcBindings = new Map<string, string>()
        const importNodes = new Map<string, AstNode>()
        for (const stmt of program.body) {
          if (
            stmt.type !== 'ImportDeclaration' ||
            stmt.source?.type !== 'Literal'
          ) {
            continue
          }
          const specifier = String(stmt.source.value)
          if (!SRC_RELATIVE_RE.test(specifier)) {
            continue
          }
          for (const spec of stmt.specifiers) {
            if (spec.local?.type === 'Identifier') {
              srcBindings.set(spec.local.name, specifier)
              importNodes.set(spec.local.name, stmt)
            }
          }
        }
        if (srcBindings.size === 0) {
          return
        }

        // 2. Find every expect(...) call, gather the identifiers used in
        //    its argument subtree, and flag any that resolve to a src
        //    binding. Report once per binding.
        const flagged = new Set<string>()
        const visit = (node: AstNode): void => {
          if (!node || typeof node !== 'object') {
            return
          }
          if (Array.isArray(node)) {
            for (let i = 0, { length } = node; i < length; i += 1) {
              visit(node[i] as AstNode)
            }
            return
          }
          if (typeof node.type !== 'string') {
            return
          }
          if (isExpectedValueMatcherCall(node)) {
            for (const name of valueIdentifiersInArguments(
              node.arguments,
              context.sourceCode,
            )) {
              if (srcBindings.has(name)) {
                flagged.add(name)
              }
            }
          }
          for (const child of getAstChildren(node, context.sourceCode)) {
            visit(child)
          }
        }
        visit(program)

        for (const name of flagged) {
          context.report({
            node: importNodes.get(name)!,
            messageId: 'srcToolInExpect',
            data: { name, specifier: srcBindings.get(name)! },
          })
        }
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line keel/no-default-export -- oxlint plugin contract
export default rule
