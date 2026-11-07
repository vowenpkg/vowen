import { getAstChildren } from '../../lib/ast-children.mts'
/**
 * Reject wording assertions over Markdown and source text, including generated
 * output. Test behavior or parse structural contracts instead. The existing
 * local lint allowance supports a documented stable heading or marker.
 */

import { makeBypassChecker } from '../../lib/comment-markers.mts'
import { isTestFile } from '../../lib/test-file.mts'

import type { AstNode, RuleContext, RuleScope } from '../../lib/rule-types.mts'

// Location does not exempt temporary, fixture, or generated files.
const REPO_SOURCE_FILE_RE = /\.(?:[jt]sx?|[mc][jt]s|md|mdx|markdown)$/i
const READ_FN_NAMES: ReadonlySet<string> = new Set(['readFile', 'readFileSync'])
const CONTENT_MATCHERS: ReadonlySet<string> = new Set([
  'toContain',
  'toContainEqual',
  'toMatch',
  'toMatchFileSnapshot',
  'toMatchInlineSnapshot',
  'toMatchSnapshot',
])
const EQUALITY_MATCHERS: ReadonlySet<string> = new Set([
  'toBe',
  'toEqual',
  'toStrictEqual',
])
const CONTENT_METHODS: ReadonlySet<string> = new Set([
  'endsWith',
  'includes',
  'match',
  'matchAll',
  'search',
  'startsWith',
])
const TEXT_METHODS: ReadonlySet<string> = new Set([
  'join',
  'replace',
  'replaceAll',
  'slice',
  'split',
  'substring',
  'toLowerCase',
  'toString',
  'toUpperCase',
  'trim',
  'trimEnd',
  'trimStart',
])
// Named text renderers provide another statically recognizable source. This
// does not treat arbitrary calls with text inputs as returning text: parsers
// and behavior helpers often consume text and return structured results.
const DOCUMENT_RENDERER_RE =
  /(?:Documentation|Markdown)$|^(?:build|format|generate|render)(?:Code|Docs|Readme|Source)$/i

function readCalleeName(node: AstNode): string | undefined {
  if (node?.type !== 'CallExpression') {
    return undefined
  }
  const callee = node.callee
  if (callee?.type === 'Identifier') {
    return callee.name
  }
  if (
    callee?.type === 'MemberExpression' &&
    !callee.computed &&
    callee.property?.type === 'Identifier'
  ) {
    return callee.property.name
  }
  return undefined
}

function subtreeNamesRepoSource(
  node: AstNode | AstNode[],
  sourceCode: RuleContext['sourceCode'],
): boolean {
  let found = false
  walkAst(
    node,
    child => {
      if (found) {
        return
      }
      if (
        child.type === 'Literal' &&
        typeof child.value === 'string' &&
        REPO_SOURCE_FILE_RE.test(child.value)
      ) {
        found = true
        return
      }
      if (child.type === 'TemplateElement') {
        const cooked = child.value?.cooked
        if (typeof cooked === 'string' && REPO_SOURCE_FILE_RE.test(cooked)) {
          found = true
        }
      }
    },
    sourceCode,
  )
  return found
}

function walkAst(
  node: AstNode | AstNode[] | undefined,
  visit: (node: AstNode) => void,
  sourceCode: RuleContext['sourceCode'],
): void {
  if (!node) {
    return
  }
  if (Array.isArray(node)) {
    for (const child of node) {
      walkAst(child, visit, sourceCode)
    }
    return
  }
  visit(node)
  for (const child of getAstChildren(node, sourceCode)) {
    walkAst(child, visit, sourceCode)
  }
}

function unwrapAwait(node: AstNode): AstNode {
  return node?.type === 'AwaitExpression' ? node.argument : node
}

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

function innerExpectCall(node: AstNode): AstNode<'CallExpression'> | undefined {
  if (node.type !== 'CallExpression') {
    return undefined
  }
  let cur: AstNode | undefined = node.callee
  while (cur) {
    if (
      cur.type === 'CallExpression' &&
      cur.callee?.type === 'Identifier' &&
      cur.callee.name === 'expect'
    ) {
      return cur
    }
    if (cur.type === 'MemberExpression') {
      cur = cur.object
      continue
    }
    if (cur.type === 'CallExpression') {
      cur = cur.callee
      continue
    }
    return undefined
  }
  return undefined
}

function assertCallKind(node: AstNode): string | undefined {
  if (node.type !== 'CallExpression') {
    return undefined
  }
  const callee = node.callee
  if (callee?.type === 'Identifier' && callee.name === 'assert') {
    return 'assert'
  }
  if (
    callee?.type === 'MemberExpression' &&
    !callee.computed &&
    callee.object?.type === 'Identifier' &&
    callee.object.name === 'assert' &&
    callee.property?.type === 'Identifier'
  ) {
    return callee.property.name
  }
  return undefined
}

function isRegexReceiver(node: AstNode | undefined): boolean {
  return node?.type === 'Literal' || node?.type === 'NewExpression'
}

function callProbesSourceText(
  node: AstNode,
  holdsSourceText: (node: AstNode | undefined) => boolean,
): boolean {
  if (node.type !== 'CallExpression') {
    return false
  }
  const callee = node.callee
  if (
    callee?.type !== 'MemberExpression' ||
    callee.computed ||
    callee.property?.type !== 'Identifier'
  ) {
    return false
  }
  const method = callee.property.name
  if (CONTENT_METHODS.has(method)) {
    return holdsSourceText(callee.object)
  }
  return (
    method === 'test' &&
    isRegexReceiver(callee.object) &&
    holdsSourceText(node.arguments?.[0])
  )
}

function expectAssertsSourceText(
  node: AstNode,
  holdsSourceText: (node: AstNode | undefined) => boolean,
  subtreeProbesSourceText: (args: AstNode[]) => boolean,
): boolean {
  if (node.type !== 'CallExpression') {
    return false
  }
  const matcher = matcherName(node)
  if (
    matcher !== undefined &&
    (CONTENT_MATCHERS.has(matcher) ||
      (EQUALITY_MATCHERS.has(matcher) && !holdsSourceText(node.arguments?.[0])))
  ) {
    const inner = innerExpectCall(node)
    if (inner && holdsSourceText(inner.arguments?.[0])) {
      return true
    }
  }
  return (
    node.callee?.type === 'Identifier' &&
    node.callee.name === 'expect' &&
    subtreeProbesSourceText(node.arguments ?? [])
  )
}

function assertAssertsSourceText(
  node: AstNode,
  holdsSourceText: (node: AstNode | undefined) => boolean,
  subtreeProbesSourceText: (args: AstNode[]) => boolean,
): boolean {
  if (node.type !== 'CallExpression') {
    return false
  }
  const kind = assertCallKind(node)
  if (kind === undefined) {
    return false
  }
  if (
    (kind === 'doesNotMatch' ||
      kind === 'match' ||
      ([
        'equal',
        'strictEqual',
        'deepEqual',
        'deepStrictEqual',
        'notEqual',
        'notStrictEqual',
      ].includes(kind) &&
        !holdsSourceText(node.arguments?.[1]))) &&
    holdsSourceText(node.arguments?.[0])
  ) {
    return true
  }
  return subtreeProbesSourceText(node.arguments ?? [])
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Test behavior or parsed structure instead of Markdown or source wording.',
      category: 'Best Practices',
      recommended: true,
    },
    fixable: undefined,
    messages: {
      sourceContentAssertion:
        'Do not assert Markdown or source wording, including generated output. Test behavior or parsed structure. A stable heading or marker requires a local allowance comment explaining its contract.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    function walk(
      node: AstNode | AstNode[] | undefined,
      visit: (node: AstNode) => void,
    ): void {
      walkAst(node, visit, context.sourceCode)
    }
    const filename = context.filename ?? context.getFilename?.() ?? ''
    if (!isTestFile(filename)) {
      return {}
    }

    const allowed = makeBypassChecker(context, 'keel/no-source-content-tests')
    return {
      Program(program: AstNode<'Program'>) {
        // Resolve the nearest lexical binding so an unrelated test cannot
        // taint another test's variable with the same name.
        const bindingInit = (
          node: AstNode<'Identifier'>,
        ): AstNode | undefined => {
          let scope: RuleScope | null = context.sourceCode.getScope(node)
          while (scope) {
            const variable = scope.set.get(node.name)
            if (variable) {
              const definition = variable.defs[0]?.node
              return definition?.type === 'VariableDeclarator'
                ? (definition.init ?? undefined)
                : undefined
            }
            scope = scope.upper
          }
          return undefined
        }

        const argsNameRepoSource = (
          args: AstNode[],
          seen = new Set<AstNode>(),
        ): boolean => {
          return args.some(argument => {
            const node = unwrapAwait(argument)
            if (seen.has(node)) {
              return false
            }
            seen.add(node)
            if (node.type === 'Identifier') {
              const init = bindingInit(node)
              return !!init && argsNameRepoSource([init], seen)
            }
            if (node.type === 'CallExpression') {
              return (
                [
                  'fileURLToPath',
                  'join',
                  'normalize',
                  'normalizePath',
                  'resolve',
                  'toUnixPath',
                ].includes(readCalleeName(node) ?? '') &&
                argsNameRepoSource(node.arguments, seen)
              )
            }
            if (node.type === 'NewExpression') {
              return (
                node.callee.type === 'Identifier' &&
                node.callee.name === 'URL' &&
                argsNameRepoSource(node.arguments, seen)
              )
            }
            if (node.type === 'BinaryExpression' && node.operator === '+') {
              return argsNameRepoSource([node.left, node.right], seen)
            }
            if (node.type === 'TemplateLiteral') {
              return (
                subtreeNamesRepoSource(node.quasis, context.sourceCode) ||
                argsNameRepoSource(node.expressions, seen)
              )
            }
            return (
              node.type === 'Literal' &&
              subtreeNamesRepoSource(node, context.sourceCode)
            )
          })
        }

        const isSourceReadCall = (node: AstNode): boolean => {
          const unwrapped = unwrapAwait(node)
          const name = readCalleeName(unwrapped)
          if (
            unwrapped.type !== 'CallExpression' ||
            name === undefined ||
            !READ_FN_NAMES.has(name)
          ) {
            return false
          }
          return argsNameRepoSource(unwrapped.arguments ?? [])
        }

        const callReturnsText = (
          value: AstNode<'CallExpression'>,
          seen: Set<AstNode>,
        ): boolean => {
          const name = readCalleeName(value)
          if (name && DOCUMENT_RENDERER_RE.test(name)) {
            return true
          }
          return (
            !!name &&
            TEXT_METHODS.has(name) &&
            value.callee.type === 'MemberExpression' &&
            holdsSourceText(value.callee.object, seen)
          )
        }

        const holdsSourceText = (
          node: AstNode | undefined,
          seen = new Set<AstNode>(),
        ): boolean => {
          if (!node) {
            return false
          }
          const value = unwrapAwait(node)
          if (value.type === 'Identifier') {
            if (seen.has(value)) {
              return false
            }
            seen.add(value)
            return holdsSourceText(bindingInit(value), seen)
          }
          if (isSourceReadCall(value)) {
            return true
          }
          if (value.type === 'CallExpression') {
            return callReturnsText(value, seen)
          }
          if (value.type === 'BinaryExpression' && value.operator === '+') {
            return (
              holdsSourceText(value.left, new Set(seen)) ||
              holdsSourceText(value.right, seen)
            )
          }
          if (value.type === 'MemberExpression' && value.computed) {
            return holdsSourceText(value.object, seen)
          }
          return false
        }

        const subtreeProbesSourceText = (args: AstNode[]): boolean => {
          let found = false
          walk(args, node => {
            if (found || node.type !== 'CallExpression') {
              return
            }
            if (callProbesSourceText(node, holdsSourceText)) {
              found = true
            }
          })
          return found
        }

        walk(program, node => {
          if (node.type !== 'CallExpression') {
            return
          }
          const asserts = calleeRootsAtExpect(node.callee)
            ? expectAssertsSourceText(
                node,
                holdsSourceText,
                subtreeProbesSourceText,
              )
            : assertAssertsSourceText(
                node,
                holdsSourceText,
                subtreeProbesSourceText,
              )
          if (asserts && !allowed(node)) {
            context.report({ node, messageId: 'sourceContentAssertion' })
          }
        })
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line keel/no-default-export -- oxlint plugin contract
export default rule
