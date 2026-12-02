/**
 * @file A regex assertion carrying a path is separator-sensitive, so its
 *   subject must be normalized first.
 *   A test that writes `/scripts\/repo\/dogfood\/run\.mts/` asserts POSIX
 *   separators. The value under test comes from `path.join`, so on win32 it
 *   carries backslashes and the assertion fails there and only there — the
 *   failure reads as a defect in the CODE rather than in the assertion, and it
 *   never reproduces for the author who wrote it.
 *   The fix is to normalize the SUBJECT, not to loosen the pattern:
 *   `assert.match(normalizePath(actual), /scripts\/repo\/run\.mts/)`.
 */

import { makeBypassChecker } from '../../lib/comment/markers.mts'

import type { AstNode, RuleContext } from '../../lib/rule/types.mts'

/**
 * The assertion callees whose subject is compared against a regex.
 */
const MATCH_METHODS: ReadonlySet<string> = new Set([
  'doesNotMatch',
  'match',
  'toMatch',
  'toNotMatch',
])

/**
 * A regex source carrying an escaped POSIX separator between two path-ish
 * segments, with a file extension or a known repo directory on one side.
 *
 * Keyed on `\/` because that is what a path regex written by hand contains; a
 * URL or a bare word never needs the escape.
 */
const PATH_LIKE_RE = /\\\/[\w.@-]*(?:\\\.[a-z]{2,5}|\\\/)/

/**
 * Whether the regex source reads as a filesystem path rather than, say, a URL.
 */
export function looksLikePathPattern(source: string): boolean {
  if (source.includes('https:') || source.includes('http:')) {
    return false
  }
  return PATH_LIKE_RE.test(source)
}

/**
 * Whether the subject is already normalized, or is a literal the author wrote
 * by hand — a literal carries whatever separator it says, so there is nothing
 * to normalize.
 */
export function subjectIsSettled(node: AstNode | undefined): boolean {
  if (!node) {
    return true
  }
  if (node.type === 'Literal' || node.type === 'TemplateLiteral') {
    return true
  }
  if (node.type !== 'CallExpression') {
    return false
  }
  const callee = node.callee
  if (callee?.type === 'Identifier') {
    return callee.name === 'normalizePath'
  }
  return callee?.type === 'MemberExpression' &&
    callee.property?.type === 'Identifier'
    ? callee.property.name === 'normalizePath'
    : false
}

/**
 * The regex argument of a match assertion, or undefined when neither argument
 * is a regex literal.
 */
export function regexArgumentOf(
  args: readonly AstNode[],
): Extract<AstNode<'Literal'>, { regex: object }> | undefined {
  for (let i = 0, { length } = args; i < length; i += 1) {
    const arg = args[i]
    if (arg?.type === 'Literal' && 'regex' in arg && arg.regex) {
      return arg
    }
  }
  return undefined
}

/**
 * The path-shaped regex a match assertion compares against, or undefined when
 * this call is not one.
 */
export function pathRegexArgumentOf(node: AstNode): AstNode | undefined {
  if (node.type !== 'CallExpression') {
    return undefined
  }
  const callee = node.callee
  if (
    callee?.type !== 'MemberExpression' ||
    callee.property?.type !== 'Identifier' ||
    !MATCH_METHODS.has(callee.property.name)
  ) {
    return undefined
  }
  const args = Array.isArray(node.arguments) ? node.arguments : []
  const regexArg = regexArgumentOf(args)
  if (!regexArg || !looksLikePathPattern(String(regexArg.regex?.pattern))) {
    return undefined
  }
  return regexArg
}

/**
 * The value being matched.
 *
 * `expect(x).toMatch(re)` carries it inside the callee's object, while
 * `assert.match(x, re)` carries it as the first argument.
 */
export function matchSubjectOf(node: AstNode): AstNode | undefined {
  if (node.type !== 'CallExpression') {
    return undefined
  }
  const callee = node.callee
  if (callee.type !== 'MemberExpression') {
    return node.arguments[0]
  }
  const name =
    callee?.property?.type === 'Identifier' ? callee.property.name : ''
  if (name.startsWith('to') && callee?.object?.type === 'CallExpression') {
    return callee.object.arguments?.[0]
  }
  return Array.isArray(node.arguments) ? node.arguments[0] : undefined
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'A regex assertion carrying a path must normalize its subject, so the test does not pass only on POSIX.',
      category: 'Best Practices',
      recommended: true,
    },
    messages: {
      banned:
        'Path regex asserted against a raw subject — normalize it first with `normalizePath(<subject>)` from `.vowen/scripts/paths/normalize.mts`. A hand-written `\\/` pattern fails on win32 only.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    const hasBypassComment = makeBypassChecker(context, 'match-normalize-paths')

    return {
      CallExpression(node: AstNode<'CallExpression'>) {
        const regexArg = pathRegexArgumentOf(node)
        if (!regexArg) {
          return
        }
        if (subjectIsSettled(matchSubjectOf(node))) {
          return
        }
        if (hasBypassComment(node)) {
          return
        }
        context.report({ node: regexArg, messageId: 'banned' })
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
