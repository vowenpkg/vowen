/*
 * @file Per vowen doctrine (the entry-guard cousin of
 *   `prefer-crlf-safe-split`): a hand-built `file://` URL from a filesystem
 *   path never matches `import.meta.url` on Windows — `process.argv[1]` is a
 *   backslashed drive-letter path while `import.meta.url` is
 *   `file:///D:/...`, so ``import.meta.url === `file://${process.argv[1]}` ``
 *   is always false there and the CLI entry silently no-ops with exit 0.
 *   Flags a template literal or string concatenation that builds a URL from
 *   a `file://` prefix plus an interpolated path. The fix is
 *   `pathToFileURL(thePath).href` from `node:url`, which encodes the
 *   platform differences (backslashes, drive letters, percent-encoding).
 *   What this does NOT touch: a constant `file://...` literal with no
 *   interpolation (a fixture or a doc string is data, not a path
 *   conversion). A genuinely intentional hand-built URL takes the escape
 *   hatch: `// oxlint-disable-next-line vowen/no-handbuilt-file-url`.
 */

import { makeBypassChecker } from '../../lib/comment/markers.mts'
import { isPluginSelfFile } from '../../lib/vowen/paths.mts'
import type { AstNode, RuleContext, RuleFixer } from '../../lib/rule/types.mts'

const FILE_URL_PREFIX = 'file://'

/**
 * One literal chunk of a template, the shape the `file://` head is read from.
 */
interface TemplateQuasi {
  value?: { cooked?: string | undefined } | undefined
}

/**
 * A TemplateLiteral node, narrowed to the two parts this rule reads.
 */
interface FileUrlTemplate {
  expressions?: AstNode[] | undefined
  quasis?: TemplateQuasi[] | undefined
}

/**
 * The `file://` prefix an INTERPOLATED template literal opens with, undefined
 * otherwise. A constant `file://…` literal with no interpolation is data — a
 * fixture or a doc string — never a path conversion.
 */
function interpolatedFileUrlHead(tpl: FileUrlTemplate): string | undefined {
  const expressions = tpl.expressions
  if (!expressions || expressions.length === 0) {
    return undefined
  }
  const head = tpl.quasis?.[0]?.value?.cooked
  if (typeof head !== 'string' || !head.startsWith(FILE_URL_PREFIX)) {
    return undefined
  }
  return head
}

/**
 * The lone interpolated expression of an exact `file://${X}` template, the only
 * shape the fixer can rewrite. Anything richer — extra prefix bytes, several
 * expressions — needs a human to decide which part is the path.
 */
function soleFileUrlExpression(
  tpl: FileUrlTemplate,
  head: string,
): AstNode | undefined {
  const expressions = tpl.expressions ?? []
  const { quasis } = tpl
  if (
    expressions.length === 1 &&
    head === FILE_URL_PREFIX &&
    quasis?.length === 2 &&
    quasis[1]?.value?.cooked === ''
  ) {
    return expressions[0]
  }
  return undefined
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Build file URLs with `pathToFileURL(...).href`, never a hand-built `file://` prefix — the string form never matches `import.meta.url` on Windows, so an entry guard built with it silently no-ops.',
      category: 'Possible Errors',
      recommended: true,
    },
    fixable: 'code',
    messages: {
      handbuiltFileUrl:
        'A hand-built file:// URL never matches import.meta.url on Windows; use `pathToFileURL(<path>).href`.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    // This rule's own source + fixtures carry the pattern as data.
    if (isPluginSelfFile(context)) {
      return {}
    }

    const hasBypassComment = makeBypassChecker(
      context,
      'vowen/no-handbuilt-file-url',
    )

    return {
      TemplateLiteral(node: AstNode<'TemplateLiteral'>) {
        const tpl = node as FileUrlTemplate
        const head = interpolatedFileUrlHead(tpl)
        if (head === undefined) {
          return
        }
        if (hasBypassComment(node)) {
          return
        }
        const soleExpression = soleFileUrlExpression(tpl, head)
        const range = (soleExpression as { range?: number[] | undefined })
          ?.range
        const sourceText = (
          context as {
            sourceCode?: { text?: string | undefined } | undefined
          }
        ).sourceCode?.text
        context.report({
          node,
          messageId: 'handbuiltFileUrl',
          ...(soleExpression && range && typeof sourceText === 'string'
            ? {
                fix(fixer: RuleFixer) {
                  const pathExpr = sourceText.slice(range[0], range[1])
                  return fixer.replaceText(
                    node,
                    `pathToFileURL(${pathExpr}).href`,
                  )
                },
              }
            : {}),
        })
      },
      BinaryExpression(node: AstNode<'BinaryExpression'>) {
        const bin = node as {
          left?: AstNode | undefined
          operator?: string | undefined
          right?: AstNode | undefined
        }
        if (bin.operator !== '+') {
          return
        }
        const left = bin.left as
          | { type?: string | undefined; value?: unknown | undefined }
          | undefined
        if (
          left?.type !== 'Literal' ||
          typeof left.value !== 'string' ||
          !left.value.startsWith(FILE_URL_PREFIX)
        ) {
          return
        }
        if (hasBypassComment(node)) {
          return
        }
        context.report({
          node,
          messageId: 'handbuiltFileUrl',
        })
      },
    }
  },
}

export default rule
