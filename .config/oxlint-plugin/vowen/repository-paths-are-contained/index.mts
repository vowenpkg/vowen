import { analyzeCrossRepositoryPaths } from '../../../../template/base/universal/.git-hooks/_shared/cross-repo.mts'
import type { AstNode, RuleContext } from '../../lib/rule/types.mts'

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Reject proven repository source path escapes.',
      recommended: true,
    },
    schema: [],
    messages: {
      escape:
        'Source path {{target}} escapes the active repository. Use pinned local source or an installed dependency.',
    },
  },
  create(context: RuleContext) {
    return {
      Program(node: AstNode) {
        const source = context.sourceCode
        const filename = context.filename
        const result = analyzeCrossRepositoryPaths(source.text, filename)
        for (const hit of result.hits) {
          context.report({
            node,
            loc: { line: hit.lineNumber, column: 0 },
            messageId: 'escape',
            data: { target: hit.matched },
          })
        }
      },
    }
  },
}
export default rule
