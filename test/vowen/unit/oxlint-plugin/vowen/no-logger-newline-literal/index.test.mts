import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-logger-newline-literal/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-logger-newline-literal', () => {
  it('flags newlines in logger calls and splits edge newlines into stream-matched blank calls', () => {
    new RuleTester().run('no-logger-newline-literal', rule, {
      valid: [
        { code: "logger.error('')\nlogger.fail('Build failed')\n" },
        { code: "console.log('\\nhello')\n" },
        { code: 'console.log(`\\nhello`)\n' },
        { code: 'logger.log(`hello ${name}`)\n' },
        {
          code: "const text = 'a\\nb'\nlog('\\nhi')\n('a\\nb')()\nlogger.group('\\nhi')\nlogger['log']('\\nhi')\ngetLogger().log('\\nhi')\nlogger.log({ a: '\\nhi' })\nvoid text\n",
        },
      ],
      invalid: [
        {
          code: "logger.error('\\n✗ Build failed')\n",
          errors: [{ messageId: 'leadingNewline' }],
          output: "logger.error('')\nlogger.fail('✗ Build failed')\n",
        },
        {
          code: "logger.log('\\n→ Next step')\n",
          errors: [{ messageId: 'leadingNewline' }],
          output: "logger.error('')\nlogger.step('→ Next step')\n",
        },
        {
          code: 'logger.log("\\nIt\'s done")\n',
          errors: [{ messageId: 'leadingNewlineNoEmoji' }],
          output: "logger.log('')\nlogger.log(\"It's done\")\n",
        },
        {
          code: "if (ok) {\n  logger.error('✔ Done\\n')\n}\n",
          errors: [{ messageId: 'trailingNewline' }],
          output:
            "if (ok) {\n  logger.success('✔ Done')\n  logger.error('')\n}\n",
        },
        {
          code: "logger.log('Done\\n')\n",
          errors: [{ messageId: 'trailingNewlineNoEmoji' }],
          output: "logger.log('Done')\nlogger.log('')\n",
        },
        {
          code: "logger.log('line1\\nline2')\n",
          errors: [{ messageId: 'embeddedNewline' }],
          output: null,
        },
        {
          code: "logger.error('\\n✗ Failed:', err)\n",
          errors: [{ messageId: 'leadingNewline' }],
          output: null,
        },
        {
          code: "const res = logger.log('\\nhi')\nconst fn = () => logger.log('\\nhi')\nvoid [res, fn]\n",
          errors: [
            { messageId: 'leadingNewlineNoEmoji' },
            { messageId: 'leadingNewlineNoEmoji' },
          ],
          output: null,
        },
        {
          code: 'logger.error(`\\n✗ Failed ${err}`)\n',
          errors: [{ messageId: 'leadingNewline' }],
          output: "logger.error('')\nlogger.fail(`✗ Failed ${err}`)\n",
        },
        {
          code: 'logger.log(`\\nnext ${step}`)\n',
          errors: [{ messageId: 'leadingNewlineNoEmoji' }],
          output: "logger.log('')\nlogger.log(`next ${step}`)\n",
        },
        {
          code: 'logger.error(`✔ Done\\n`)\n',
          errors: [{ messageId: 'trailingNewline' }],
          output: "logger.success(`✔ Done`)\nlogger.error('')\n",
        },
        {
          code: 'logger.log(`Done ${n}\\n`)\n',
          errors: [{ messageId: 'trailingNewlineNoEmoji' }],
          output: "logger.log(`Done ${n}`)\nlogger.log('')\n",
        },
        {
          code: 'logger.log(`\\nhi`, extra)\n',
          errors: [{ messageId: 'leadingNewlineNoEmoji' }],
          output: null,
        },
        {
          code: 'logger.log(`a\\nb`)\n',
          errors: [{ messageId: 'embeddedNewline' }],
          output: null,
        },
        {
          code: 'logger.log(`a ${x}\\nb`)\n',
          errors: [{ messageId: 'embeddedNewline' }],
          output: null,
        },
        {
          code: 'logger.log(`\\nhi\\n`)\n',
          errors: [{ messageId: 'leadingNewlineNoEmoji' }],
          output: null,
        },
      ],
    })
  })

  it('handles defensive AST edge cases cleanly', () => {
    let reported = 0
    const listener = rule.create({
      sourceCode: { getText: () => 'logger.log(`\\nhi`)' },
      report: () => {
        reported += 1
      },
    } as never)
    const call: Record<string, unknown> = {
      type: 'CallExpression',
      callee: {
        type: 'MemberExpression',
        object: { type: 'Identifier', name: 'logger' },
        property: { type: 'Identifier', name: 'log' },
      },
    }
    const stmt = { type: 'ExpressionStatement', expression: call }
    call['parent'] = stmt
    const tpl = {
      type: 'TemplateLiteral',
      parent: call,
      quasis: [{ type: 'TemplateElement', value: { cooked: '\nhi' } }],
    }
    call['arguments'] = [tpl]
    listener.TemplateLiteral?.(tpl as never)
    assert.equal(reported, 1)

    // Uncooked quasis + detached parent chain (no range/start on stmt).
    const detachedStmt = { type: 'ExpressionStatement', expression: call }
    call['parent'] = detachedStmt
    const tplBadLeading = {
      type: 'TemplateLiteral',
      parent: call,
      range: [11, 17],
      quasis: [
        { type: 'TemplateElement', value: { cooked: '\nhi' } },
        { type: 'TemplateElement', value: { cooked: undefined } },
      ],
    }
    call['arguments'] = [tplBadLeading]
    listener.TemplateLiteral?.(tplBadLeading as never)

    const tplBadTrailing = {
      type: 'TemplateLiteral',
      parent: call,
      range: [11, 17],
      quasis: [
        { type: 'TemplateElement', value: { cooked: undefined } },
        { type: 'TemplateElement', value: { cooked: 'hi\n' } },
      ],
    }
    call['arguments'] = [tplBadTrailing]
    listener.TemplateLiteral?.(tplBadTrailing as never)

    // Detached call (parent chain terminates without ExpressionStatement).
    call['parent'] = { type: 'BinaryExpression' }
    call['arguments'] = [tplBadLeading]
    listener.TemplateLiteral?.(tplBadLeading as never)
    assert.equal(reported, 4)
  })
})
