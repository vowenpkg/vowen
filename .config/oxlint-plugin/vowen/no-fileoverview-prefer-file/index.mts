/*
 * @file Flags a file-doc JSDoc block whose tag is `@fileoverview` and autofixes
 *   it to `@file`. Only the leading file-doc block comment (the first `/** ... *`/``
 *   before any code) is inspected. Inline `//` comments, string literals, and
 *   non-leading block comments are never touched, so a file that mentions
 *   `@fileoverview` as documentation data is not false-positive-flagged.
 *
 *   Why `@file`: the vowen writes `@file` uniformly; `@fileoverview` is a JSDoc
 *   alias that doc generators (e.g. TypeDoc) do not always recognise, so a
 *   file-doc tagged `@fileoverview` shows up with an empty description in
 *   generated API output.
 */

import type {
  AstComment,
  AstNode,
  RuleContext,
  RuleFixer,
} from '../../lib/rule/types.mts'

// Matches a literal `@fileoverview` tag token in a block-comment body.
// The body does NOT include the surrounding `/*` and `*/` delimiters. The
// tag may be at the very start (after the opening `*` of a JSDoc block) or
// after whitespace / newline + `*` continuations. We capture only the exact
// token so the fixer can replace it without touching the rest of the comment.
const FILEOVERVIEW_TAG_RE = /@fileoverview\b/

/**
 * Offset where the program's first statement starts, or Infinity when the file
 * holds no statements at all.
 */
function firstStatementStart(node: AstNode): number {
  const bodyNodes: AstNode[] =
    (node as { body?: AstNode[] | undefined }).body ?? []
  return bodyNodes.length > 0
    ? ((bodyNodes[0] as { range?: [number, number] | undefined }).range?.[0] ??
        Infinity)
    : Infinity
}

/**
 * The leading file-doc comment: the first JSDoc block comment in the file
 * (body starts with `*`), and only when it starts before the first statement.
 * Any later JSDoc block is out of scope.
 */
function leadingFileDocComment(
  comments: AstComment[],
  firstCodeStart: number,
): AstComment | undefined {
  for (let i = 0, { length } = comments; i < length; i += 1) {
    const c = comments[i]!
    if (c.type !== 'Block') {
      continue
    }
    const body: string = (c.value as string) ?? ''
    if (!body.startsWith('*')) {
      continue
    }
    const commentStart: number =
      (c.range as [number, number] | undefined)?.[0] ?? Infinity
    return commentStart < firstCodeStart ? c : undefined
  }
  return undefined
}

const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Use `@file` instead of `@fileoverview` in the leading file-doc block comment.',
      category: 'Stylistic Issues',
      recommended: true,
    },
    fixable: 'code',
    messages: {
      preferFile:
        'Rename the `@fileoverview` tag to `@file` (recognised by doc generators).',
    },
    schema: [],
  },

  create(context: RuleContext) {
    const sourceCode = context.getSourceCode
      ? context.getSourceCode()
      : context.sourceCode
    return {
      Program(node: AstNode<'Program'>) {
        const comments: AstComment[] = sourceCode.getAllComments
          ? sourceCode.getAllComments()
          : []

        const fileDoc = leadingFileDocComment(
          comments,
          firstStatementStart(node),
        )
        if (!fileDoc) {
          return
        }

        /* c8 ignore start - fileDoc.value is always a string: leadingFileDocComment returns only comments whose value passed startsWith('*') */
        const body: string = (fileDoc.value as string) ?? ''
        /* c8 ignore stop */
        if (!FILEOVERVIEW_TAG_RE.test(body)) {
          return
        }

        context.report({
          node: fileDoc,
          messageId: 'preferFile',
          fix(fixer: RuleFixer) {
            // Replace the full comment node. The comment value is the text
            // BETWEEN `/*` and `*/`, so rebuild with the fixed body.
            const fixedBody = body.replace(FILEOVERVIEW_TAG_RE, '@file')
            return fixer.replaceText(fileDoc, `/*${fixedBody}*/`)
          },
        })
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
