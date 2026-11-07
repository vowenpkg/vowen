/*
 * @file Route filesystem deletion through the library helpers. Prefer
 *   `strictDelete()` / `strictDeleteSync()`, then the safe helpers when needed.
 *   The autofix uses the safe API available in the installed tooling dependency.
 *   Detects:
 *
 *   - `fs.rm(...)` / `fs.rmSync(...)` / `fs.promises.rm(...)`
 *   - `fs.unlink(...)` / `fs.unlinkSync(...)`
 *   - `fs.rmdir(...)` / `fs.rmdirSync(...)` with options. Empty-only single
 *     path calls are allowed. Autofix: rewrites the call to
 *     `safeDelete(path)` / `safeDeleteSync(path)` AND injects `import {
 *     safeDelete } from '@fleet/lib-stable/fs/safe'` (or
 *     `safeDeleteSync`) when missing. The autofix is conservative — it only
 *     fires when the call shape is "obviously equivalent" to safeDelete:
 *   - The first argument is a single expression, the path.
 *   - Any second argument is an options object literal (we drop it; safeDelete
 *     handles recursive/force internally).
 *   - No third argument (rules out fs.rm with an explicit callback).
 *   - Not a node-callback-style usage, no trailing function expression. Skipped
 *     reported without fix:
 *   - `fs.rm(p, opts, cb)` — node-callback style; semantics differ.
 *   - Calls whose result is checked/assigned in a way that depends on fs.rm's
 *     specific throw-on-missing or callback contract. Spawn-based bans (`rm
 *     -rf`, `Remove-Item`) live in a separate hook
 *     (`.claude/hooks/vowen/path-guard/`) — this rule covers the JavaScript
 *     side.
 */

import {
  appendImportFixes,
  summarizeImportTarget,
} from '../../_shared/inject-import.mts'

import type { AstNode, RuleContext, RuleFixer } from '../../lib/rule-types.mts'
import {
  preferLibHelperMessage,
  stableLibSpecifier,
} from '../../lib/vowen-lib-messages.mts'

const DELETE_METHODS = new Set([
  'rm',
  'rmdir',
  'rmdirSync',
  'rmSync',
  'unlink',
  'unlinkSync',
])

const SYNC_METHODS = new Set(['rmdirSync', 'rmSync', 'unlinkSync'])

const FS_SOURCES = new Set(['fs', 'fs/promises', 'node:fs', 'node:fs/promises'])

/**
 * Record the local name of every node:fs delete method a single import
 * declaration brings in, honoring `as` aliases.
 */
function recordFsDeleteLocalNames(
  specifiers: AstNode[],
  fsDeleteLocals: Map<string, string>,
): void {
  for (let i = 0, { length } = specifiers; i < length; i += 1) {
    const spec = specifiers[i]!
    if (
      spec.type === 'ImportSpecifier' &&
      spec.imported?.type === 'Identifier' &&
      DELETE_METHODS.has(spec.imported.name) &&
      spec.local?.type === 'Identifier'
    ) {
      fsDeleteLocals.set(spec.local.name, spec.imported.name)
    }
  }
}

/**
 * Bare named-import delete calls (`import { rmSync } from 'node:fs';
 * rmSync(p)`) are the common test-cleanup shape and slip past a
 * MemberExpression-only match. Map each fs delete method's LOCAL name to its
 * imported name so a bare call to it is caught too. Only the node:fs family is
 * trusted — a local `rm`/`unlink` helper is never flagged.
 */
function collectFsDeleteLocals(
  program: AstNode<'Program'> | undefined,
): Map<string, string> {
  const fsDeleteLocals = new Map<string, string>()
  const body = program?.body
  if (!Array.isArray(body)) {
    return fsDeleteLocals
  }
  for (let i = 0, { length } = body; i < length; i += 1) {
    const stmt = body[i]!
    if (
      stmt.type !== 'ImportDeclaration' ||
      typeof stmt.source?.value !== 'string' ||
      !FS_SOURCES.has(stmt.source.value) ||
      !Array.isArray(stmt.specifiers)
    ) {
      continue
    }
    recordFsDeleteLocalNames(stmt.specifiers, fsDeleteLocals)
  }
  return fsDeleteLocals
}

// The module the replacements come from. Named once so the injected import line
// and the merge lookup cannot drift apart.
const SAFE_MODULE = '@fleet/lib-stable/fs/safe'

/**
 * @type {import('eslint').Rule.RuleModule}
 */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Prefer strict deletion helpers, then safe deletion helpers, over direct filesystem deletion.',
      category: 'Best Practices',
      recommended: true,
    },
    fixable: 'code',
    messages: {
      banned: `${preferLibHelperMessage({
        helpers: 'strictDelete / strictDeleteSync',
        saw: '`{{method}}()`',
        subpath: 'fs/strict',
      })} Use safeDelete / safeDeleteSync from ${stableLibSpecifier('fs/safe')} when strict deletion does not fit. The autofix uses the safe helpers.`,
    },
    schema: [],
  },

  create(context: RuleContext) {
    const sourceCode = context.getSourceCode
      ? context.getSourceCode()
      : context.sourceCode

    const fsDeleteLocals = collectFsDeleteLocals(sourceCode.ast)

    // One summary per replacement target — async (safeDelete) and
    // sync (safeDeleteSync) are separate import names from the same
    // specifier, so each gets its own summary cache.
    const summaryCache = new Map<
      string,
      ReturnType<typeof summarizeImportTarget>
    >()

    function ensureSummary(importName: string) {
      let s = summaryCache.get(importName)
      if (s) {
        return s
      }
      s = summarizeImportTarget(
        sourceCode.ast,
        importName,
        undefined,
        SAFE_MODULE,
      )
      summaryCache.set(importName, s)
      return s
    }

    /**
     * The autofix only fires when the call shape is unambiguous: fs.rm(path)
     * fs.rm(path, { ...opts }) fs.rmSync(path) fs.rmSync(path, { ...opts })
     *
     * Bail on: - 0 args (malformed; skip) - 3+ args (callback-style fs.rm —
     * semantics differ) - 2nd arg is a function expression (callback-style) -
     * any spread argument (...args; can't reason about arity)
     */
    function isFixable(node: AstNode<'CallExpression'>) {
      const args = node.arguments
      if (args.length === 0 || args.length > 2) {
        return false
      }
      for (let i = 0, { length } = args; i < length; i += 1) {
        const a = args[i]!
        if (a.type === 'SpreadElement') {
          return false
        }
      }
      if (args.length === 2) {
        const second = args[1]!
        if (
          second.type === 'ArrowFunctionExpression' ||
          second.type === 'FunctionExpression'
        ) {
          return false
        }
      }
      return true
    }

    // Resolve the fs delete method this call invokes, or undefined if it isn't
    // one. Covers `fs.rm` / `fs.promises.rm` / `promises.rm` / `fsPromises.rm`
    // (member) AND a bare `rmSync(...)` whose name is a node:fs delete import
    // (bare). A method call on an unrelated object (`child.unlink()`) or a local
    // `rm`/`unlink` helper, not imported from fs, is skipped.
    function detectFsDeleteMethod(callee: AstNode): string | undefined {
      if (callee.type === 'MemberExpression') {
        if (
          callee.property.type !== 'Identifier' ||
          !DELETE_METHODS.has(callee.property.name)
        ) {
          return undefined
        }
        const obj = callee.object
        const objName =
          obj.type === 'Identifier'
            ? obj.name
            : obj.type === 'MemberExpression' &&
                obj.property.type === 'Identifier'
              ? obj.property.name
              : undefined
        if (!objName || !/^(fs|fsPromises|fsp|promises)$/.test(objName)) {
          return undefined
        }
        return callee.property.name
      }
      if (callee.type === 'Identifier') {
        return fsDeleteLocals.get(callee.name)
      }
      return undefined
    }

    return {
      CallExpression(node: AstNode<'CallExpression'>) {
        const method = detectFsDeleteMethod(node.callee)
        if (!method) {
          return
        }
        if (
          (method === 'rmdir' || method === 'rmdirSync') &&
          node.arguments.length === 1 &&
          node.arguments[0]?.type !== 'SpreadElement'
        ) {
          return
        }
        const isSync = SYNC_METHODS.has(method)
        const replacement = isSync ? 'safeDeleteSync' : 'safeDelete'

        if (!isFixable(node)) {
          context.report({
            node,
            messageId: 'banned',
            data: { method },
          })
          return
        }

        const s = ensureSummary(replacement)
        const pathArg = node.arguments[0]
        const pathText = sourceCode.getText(pathArg)

        context.report({
          node,
          messageId: 'banned',
          data: { method },
          fix(fixer: RuleFixer) {
            return [
              fixer.replaceText(node, `${replacement}(${pathText})`),
              ...appendImportFixes(
                s,
                fixer,
                `import { ${replacement} } from '${SAFE_MODULE}'`,
                undefined,
                replacement,
              ),
            ]
          },
        })
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line keel/no-default-export -- oxlint plugin contract
export default rule
