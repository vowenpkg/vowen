/**
 * @file Per CLAUDE.md "Cross-platform path matching" — when code matches
 *   against a path string, normalize the path FIRST with `normalizePath` from
 *   Vowen's `paths/normalize` and write the regex against `/` only, rather than
 *   rewriting separators by hand with a `.replace(...)` / `.replaceAll(...)`
 *   over a path-separator regex or a literal backslash-to- slash replacement. A
 *   manual `p.replace(/\\/g, '/')` or a dual-separator character class (`[\\/]`
 *   / `[/\\]`) replaced with `'/'` is the exact shape `normalizePath` exists to
 *   replace: it gives one path representation across darwin / linux / win32, so
 *   a regex written against `/` works everywhere. Flags a `CallExpression`
 *   whose callee is a `.replace(` / `.replaceAll(` MemberExpression and whose
 *   FIRST argument is a separator regex, a manual rewrite, OR a `.test(` /
 *   `.exec(` call whose RECEIVER is a separator regex (a manual match —
 *   `/[/\\]/.test(p)` on an un-normalized path). No autofix — the rewrite is
 *   contextual (the right shape is `normalizePath(p)` at the input boundary,
 *   not a local substitution), so the AI-fix tier handles it. Skips the
 *   canonical rewrite implementations: Vowen's own `paths/normalize`,
 *   dependency-free path helpers, and standalone GitHub Action helpers. Pairs
 *   with the `path-regex-normalize-nudge` Stop hook + the
 *   `vowen/cross-platform-path-matching` doctrine.
 */

import { normalizePath } from '../../../../.vowen/scripts/paths/normalize.mts'
import {
  appendImportFixes,
  summarizeImportTarget,
  vowenSourceSpecifier,
} from '../../shared/inject-import.mts'

import type {
  AstNode,
  RuleContext,
  RuleFixer,
  RuleScope,
} from '../../lib/rule/types.mts'
import { preferLibHelperMessage } from '../../lib/vowen/lib-messages.mts'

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

// Canonical separator-rewrite implementations that implement the rule behavior, so the rule must not point them at themselves.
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

const NORMALIZE_PATH_SOURCE = '.vowen/scripts/paths/normalize.mts'

function isGlobalSeparatorRewriteRegex(node: AstNode | undefined): boolean {
  const flags =
    (node as (AstNode & { regex?: { flags?: string } }) | undefined)?.regex
      ?.flags ?? ''
  return flags.includes('g')
}

function importsNormalizePath(program: AstNode<'Program'>): boolean {
  for (const stmt of program.body) {
    if (stmt.type !== 'ImportDeclaration' || stmt.importKind === 'type') {
      continue
    }
    for (const spec of stmt.specifiers) {
      if (
        spec.type === 'ImportSpecifier' &&
        spec.importKind !== 'type' &&
        spec.imported.type === 'Identifier' &&
        spec.imported.name === 'normalizePath' &&
        spec.local.name === 'normalizePath'
      ) {
        return true
      }
    }
  }
  return false
}

function isNormalizePathShadowedLocally(
  sourceCode: RuleContext['sourceCode'],
  node: AstNode,
): boolean {
  let scope: RuleScope | null | undefined = sourceCode.getScope?.(node)
  while (scope && scope.type !== 'module' && scope.type !== 'global') {
    if (scope.set?.has('normalizePath')) {
      return true
    }
    scope = scope.upper
  }
  return false
}

const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        "Normalize a path with Vowen's `normalizePath` helper instead of rewriting separators by hand with a `.replace(...)` over a path-separator regex, or matching one with `.test(...)` / `.exec(...)`.",
      category: 'Best Practices',
      recommended: true,
    },
    fixable: 'code',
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
    const rawFilename = context.filename ?? context.getFilename?.() ?? ''
    const filename = normalizePath(rawFilename)
    // Canonical separator-rewrite homes implement the rule's behavior or
    // implement the rule behavior.
    if (CANONICAL_REWRITE_HOME_RE.test(filename)) {
      return {}
    }
    const sourceCode = context.getSourceCode
      ? context.getSourceCode()
      : context.sourceCode
    let summary: ReturnType<typeof summarizeImportTarget> | undefined
    let hasImportedNormalize: boolean | undefined
    let importSpecifier: string | undefined

    function ensureImportPlan() {
      if (!summary) {
        importSpecifier =
          rawFilename && !rawFilename.startsWith('<')
            ? vowenSourceSpecifier(rawFilename, NORMALIZE_PATH_SOURCE)
            : NORMALIZE_PATH_SOURCE
        summary = summarizeImportTarget(
          sourceCode.ast,
          'normalizePath',
          'normalizePath',
          importSpecifier,
        )
        hasImportedNormalize = importsNormalizePath(sourceCode.ast)
      }
      return {
        hasImportedNormalize: hasImportedNormalize!,
        importSpecifier: importSpecifier!,
        summary,
      }
    }

    function canAutofixNormalizePath(node: AstNode): boolean {
      const plan = ensureImportPlan()
      if (plan.summary.hasLocal && !plan.hasImportedNormalize) {
        return false
      }
      return !isNormalizePathShadowedLocally(sourceCode, node)
    }

    return {
      CallExpression(node: AstNode<'CallExpression'>) {
        const callee = node.callee
        if (callee?.type !== 'MemberExpression') {
          return
        }
        const method =
          !callee.computed && callee.property.type === 'Identifier'
            ? callee.property.name
            : undefined
        // `.replace(regex, …)` / `.replaceAll(regex, …)` — a manual rewrite; the
        // separator regex is the FIRST argument.
        const isRegexRewrite =
          isSeparatorRewriteRegex(node.arguments?.[0]) &&
          isForwardSlashReplacement(node)
        const isStringRewrite = isBackslashToSlashStringRewrite(node)
        if (
          (method === 'replace' || method === 'replaceAll') &&
          (isRegexRewrite || isStringRewrite)
        ) {
          const isOptionalChain = Boolean(
            callee.optional ||
              node.optional ||
              node.parent?.type === 'ChainExpression',
          )
          const isAllOccurrences =
            method === 'replaceAll' ||
            (isRegexRewrite &&
              isGlobalSeparatorRewriteRegex(node.arguments?.[0]))
          if (
            !isOptionalChain &&
            isAllOccurrences &&
            canAutofixNormalizePath(node)
          ) {
            const plan = ensureImportPlan()
            const targetText = sourceCode.getText(callee.object)
            const importLine = `import { normalizePath } from '${plan.importSpecifier}'`
            context.report({
              node,
              messageId: 'preferNormalizePath',
              fix(fixer: RuleFixer) {
                return [
                  fixer.replaceText(node, `normalizePath(${targetText})`),
                  ...appendImportFixes(
                    plan.summary,
                    fixer,
                    importLine,
                    undefined,
                    'normalizePath',
                  ),
                ]
              },
            })
            return
          }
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
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
