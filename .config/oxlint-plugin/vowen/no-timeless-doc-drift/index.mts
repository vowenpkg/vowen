/**
 * @file `vowen/no-timeless-doc-drift` — forbid dated stamps, implementation-stage
 *   phase/wave/tier labels, rollout `vN` labels, and `shipped` phrasing in
 *   source comments, reading the same shared matcher used by PreToolUse hooks
 *   and `check-timeless-docs.mts`.
 *   Escape hatch: `timeless-docs: allow` on the comment line.
 */

import {
  TIMELESS_DOCS_ALLOW_MARKER,
  checkTimelessDocsText,
} from '../../../../packages/ai/catalog/hooks/vowen/shared/timeless-docs.mts'

import { normalizePath } from '../../../../.vowen/scripts/paths/normalize.mts'

import type { AstComment, AstNode, RuleContext } from '../../lib/rule/types.mts'

export { TIMELESS_DOCS_ALLOW_MARKER }

export const TIMELESS_DEFINITION_SUFFIXES: readonly string[] = [
  'packages/ai/catalog/hooks/vowen/shared/timeless-docs.mts',
  '.claude/hooks/vowen/shared/timeless-docs.mts',
  '.config/oxlint-plugin/vowen/no-timeless-doc-drift/index.mts',
]

export function isTimelessDefinitionModule(filename: string): boolean {
  const normalized = normalizePath(filename)
  return TIMELESS_DEFINITION_SUFFIXES.some(suffix =>
    normalized.endsWith(suffix),
  )
}

export function timelessDriftInComment(
  filename: string,
  text: string,
): ReadonlyArray<{
  line: number
  match: string
  message: string
  rule: string
}> {
  return checkTimelessDocsText(filename, text).map(hit => ({
    __proto__: null,
    line: hit.line,
    match: hit.match,
    message: hit.message,
    rule: hit.rule,
  }))
}

const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Forbid dated entries, phase/wave/tier rollout labels, rollout vN tags, and shipped phrasing in comments using the shared timeless-docs matcher.',
      category: 'Stylistic Issues',
    },
    schema: [],
  },
  create(context: RuleContext) {
    return {
      Program(node: AstNode<'Program'>) {
        const filename = String(context.filename ?? '')
        if (isTimelessDefinitionModule(filename)) {
          return
        }
        const comments = context.sourceCode?.getAllComments?.() ?? []
        for (let i = 0, { length } = comments; i < length; i += 1) {
          const comment: AstComment = comments[i]!
          const found = timelessDriftInComment(
            filename,
            String(comment.value ?? ''),
          )
          for (let j = 0, { length: fLen } = found; j < fLen; j += 1) {
            const hit = found[j]!
            context.report({
              node: comment ?? node,
              message: `[${hit.rule}] ${hit.message} Escape with \`${TIMELESS_DOCS_ALLOW_MARKER}\` on the line.`,
            })
          }
        }
      },
    }
  },
}

export default rule
