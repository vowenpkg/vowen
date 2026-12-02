/*
 * @file Prefer a positive ternary test. Swapping the result branches while
 *   removing an odd run of leading `!` operators keeps the behavior unchanged
 *   and makes the true case read first.
 */

import type {
  AstNode,
  RuleContext,
  RuleFixer,
  RuleToken,
} from '../../lib/rule/types.mts'

const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Use a positive condition in a ternary and swap its result branches.',
      category: 'Stylistic Issues',
      recommended: true,
    },
    fixable: 'code',
    messages: {
      preferPositive:
        'Use a positive ternary condition and swap the result branches.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    const sourceCode = context.getSourceCode
      ? context.getSourceCode()
      : context.sourceCode

    return {
      ConditionalExpression(node: AstNode<'ConditionalExpression'>) {
        const negations: RuleToken[] = []
        let test = node.test
        while (test.type === 'UnaryExpression' && test.operator === '!') {
          const operator = sourceCode.getFirstToken(test)
          if (!operator || operator.value !== '!') {
            return
          }
          negations.push(operator)
          test = test.argument
        }

        if (negations.length === 0 || negations.length % 2 === 0) {
          return
        }

        context.report({
          node,
          messageId: 'preferPositive',
          fix(fixer: RuleFixer) {
            return [
              ...negations.map(operator => fixer.remove(operator)),
              fixer.replaceText(
                node.consequent,
                sourceCode.getText(node.alternate),
              ),
              fixer.replaceText(
                node.alternate,
                sourceCode.getText(node.consequent),
              ),
            ]
          },
        })
      },
    }
  },
}

export default rule
