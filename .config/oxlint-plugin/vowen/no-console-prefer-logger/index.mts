/*
 * @file Route console calls through Vowen's script-output API, which preserves
 *   JSON-mode output routing. The autofix imports `getScriptLogger()` from the
 *   Vowen source path and binds one module-level logger.
 */

import {
  appendImportFixes,
  summarizeImportTarget,
  vowenSourceSpecifier,
} from '../../_shared/inject-import.mts'

import type { AstNode, RuleContext, RuleFixer } from '../../lib/rule/types.mts'
import { preferLibHelperMessage } from '../../lib/vowen/lib-messages.mts'

const CONSOLE_TO_LOGGER = {
  debug: 'log',
  error: 'error',
  info: 'log',
  log: 'log',
  trace: 'log',
  warn: 'error',
}

/**
 * @type {import('eslint').Rule.RuleModule}
 */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Use Vowen script output via getScriptLogger from .vowen/scripts/process/script-output.mts.',
      category: 'Best Practices',
      recommended: true,
    },
    fixable: 'code',
    messages: {
      banned: preferLibHelperMessage({
        helpers: 'logger.{{loggerMethod}}()',
        saw: 'console.{{method}}()',
        subpath: 'process/script-output',
      }),
    },
    schema: [],
  },

  create(context: RuleContext) {
    const sourceCode = context.getSourceCode
      ? context.getSourceCode()
      : context.sourceCode

    const module = vowenSourceSpecifier(
      context.filename ?? context.getFilename?.() ?? '',
      '.vowen/scripts/process/script-output.mts',
    )
    const importLine = `import { getScriptLogger } from '${module}'`
    const hoistLine = 'const logger = getScriptLogger()'
    let summary: ReturnType<typeof summarizeImportTarget> | undefined

    function ensureSummary() {
      if (summary) {
        return summary
      }
      summary = summarizeImportTarget(
        sourceCode.ast,
        'getScriptLogger',
        'logger',
        module,
      )
      return summary
    }

    return {
      MemberExpression(node: AstNode<'MemberExpression'>) {
        if (
          node.object.type !== 'Identifier' ||
          node.object.name !== 'console' ||
          node.property.type !== 'Identifier'
        ) {
          return
        }
        const method = node.property.name
        const loggerMethod = (CONSOLE_TO_LOGGER as Record<string, string>)[
          method
        ]
        if (!loggerMethod) {
          return
        }

        // Only flag when console.<method> is the callee of a call
        // (skip e.g. `typeof console.log` or destructuring).
        const parent = node.parent
        if (
          !parent ||
          parent.type !== 'CallExpression' ||
          parent.callee !== node
        ) {
          return
        }

        const s = ensureSummary()

        context.report({
          node,
          messageId: 'banned',
          data: { method, loggerMethod },
          fix(fixer: RuleFixer) {
            return [
              fixer.replaceText(node, `logger.${loggerMethod}`),
              ...appendImportFixes(s, fixer, importLine, hoistLine),
            ]
          },
        })
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
