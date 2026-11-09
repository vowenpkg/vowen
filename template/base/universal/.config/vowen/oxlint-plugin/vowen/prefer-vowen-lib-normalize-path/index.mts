/**
 * @file Per CLAUDE.md "Cross-platform path matching" — when code matches
 *   against a path string, normalize the path FIRST with `normalizePath` from
 *   keel-lib's `paths/normalize` and write the regex against `/` only,
 *   rather than rewriting separators by hand with a `.replace(...)` /
 *   `.replaceAll(...)` over a path-separator regex or a literal backslash-to-
 *   slash replacement. A manual `p.replace(/\\/g, '/')` or a dual-separator
 *   character class (`[\\/]` / `[/\\]`) replaced with `'/'` is the exact shape
 *   `normalizePath` exists to replace:
 *   it gives one path representation across darwin / linux / win32, so a regex
 *   written against `/` works everywhere. Flags a `CallExpression` whose callee
 *   is a `.replace(` / `.replaceAll(` MemberExpression and whose FIRST argument
 *   is a separator regex, a manual rewrite, OR a `.test(` / `.exec(` call
 *   whose RECEIVER is a separator regex (a manual match — `/[/\\]/.test(p)` on
 *   an un-normalized path). No autofix — the rewrite is contextual (the right
 *   shape is `normalizePath(p)` at the input boundary, not a local
 *   substitution), so the AI-fix tier handles it. Skips canonical rewrite
 *   implementations that run before lib-stable is available: lib's own
 *   `paths/normalize`, the keel's dep-0 helpers, and standalone GitHub Action
 *   helpers. Pairs with the `path-regex-normalize-nudge` Stop hook + the
 *   `keel/cross-platform-path-matching` doctrine.
 */

import { normalizePath } from '../../../../../scripts/vowen/paths/normalize.mts'

import type { AstNode, RuleContext } from '../../lib/rule-types.mts'
import { preferLibHelperMessage } from '../../lib/vowen-lib-messages.mts'

// The three path-separator-rewrite regex pattern SOURCES this rule steers away
// from. Matched against `node.regex.pattern` (the raw source between the
// slashes), NOT against JS string escaping:
//
//   - `\\`        — a lone backslash matcher: `p.replace(/\\/g, '/')`.
//   - `[\\/]`     — escaped-backslash + slash character class, either separator.
//   - `[/\\]`     — slash + escaped-backslash character class, either separator.
//
// Deliberately narrow so an honest `.replace()` over non-path text (a URL
// segment, a Windows-newline strip `/\r\n/`, an arbitrary class) does not
// false-positive — a false-positive error rule gets disabled.
const SEPARATOR_REWRITE_PATTERNS: ReadonlySet<string> = new Set([
  '[/\\\\]',
  '[\\\\/]',
  '\\\\',
])

// Canonical separator-rewrite implementations that run before lib-stable is
// available, so the rule must not point them at themselves.
const CANONICAL_REWRITE_HOME_RE =
  /\/(?:\.github\/actions\/vowen\/_shared\/codeql-languages|\.github\/actions\/vowen\/cache-pnpm-store\/resolve-store-cache|fs\/unix-path|paths\/normalize|scripts\/vowen\/github\/tracked-surface)\.[mc]?[jt]s$/

// A regex literal whose source rewrites path separators.
function isSeparatorRewriteRegex(node: AstNode | undefined): boolean {
  if (!node || node.type !== 'Literal' || !('regex' in node)) {
    return false
  }
  const pattern: string = node.regex.pattern ?? ''
  return SEPARATOR_REWRITE_PATTERNS.has(pattern)
}

function isBackslashToSlashStringRewrite(
  node: AstNode<'CallExpression'>,
): boolean {
  const search = node.arguments?.[0]
  const replacement = node.arguments?.[1]
  return (
    search?.type === 'Literal' &&
    search.value === '\\' &&
    replacement?.type === 'Literal' &&
    replacement.value === '/'
  )
}

function isForwardSlashReplacement(node: AstNode<'CallExpression'>): boolean {
  const replacement = node.arguments?.[1]
  return replacement?.type === 'Literal' && replacement.value === '/'
}

function isNormalizePathCall(node: AstNode | undefined): boolean {
  return (
    node?.type === 'CallExpression' &&
    node.callee?.type === 'Identifier' &&
    node.callee.name === 'normalizePath'
  )
}

const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        "Normalize a path with `normalizePath` from keel-lib's `paths/normalize` instead of rewriting separators by hand with a `.replace(...)` over a path-separator regex, or matching one with `.test(...)` / `.exec(...)`. Under `scripts/` and `.claude/hooks/` import it from the `-stable` alias, which is what every hook in the tree uses.",
      category: 'Best Practices',
      recommended: true,
    },
    fixable: undefined,
    messages: {
      preferNormalizePath: preferLibHelperMessage({
        helpers: '`normalizePath`',
        saw: 'A manual path separator rewrite',
        subpath: 'paths/normalize',
      }),
      preferNormalizePathMatch:
        'Normalize the path with `normalizePath` first; a dual-separator regex means it was never normalized.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    const filename = normalizePath(
      context.filename ?? context.getFilename?.() ?? '',
    )
    // Canonical separator-rewrite homes implement the rule's behavior or
    // execute before lib-stable is available.
    if (CANONICAL_REWRITE_HOME_RE.test(filename)) {
      return {}
    }
    return {
      CallExpression(node: AstNode<'CallExpression'>) {
        const callee = node.callee
        if (callee?.type !== 'MemberExpression') {
          return
        }
        const method =
          callee.property.type === 'Identifier'
            ? callee.property.name
            : undefined
        // `.replace(regex, …)` / `.replaceAll(regex, …)` — a manual rewrite; the
        // separator regex is the FIRST argument.
        if (
          (method === 'replace' || method === 'replaceAll') &&
          ((isSeparatorRewriteRegex(node.arguments?.[0]) &&
            isForwardSlashReplacement(node)) ||
            isBackslashToSlashStringRewrite(node))
        ) {
          context.report({ node, messageId: 'preferNormalizePath' })
          return
        }
        // `/regex/.test(path)` / `/regex/.exec(path)` — a manual match; the
        // separator regex is the RECEIVER (`callee.object`), not an argument.
        if (
          (method === 'exec' || method === 'test') &&
          isSeparatorRewriteRegex(callee.object) &&
          !isNormalizePathCall(node.arguments?.[0])
        ) {
          context.report({ node, messageId: 'preferNormalizePathMatch' })
        }
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line keel/no-default-export -- oxlint plugin contract
export default rule
