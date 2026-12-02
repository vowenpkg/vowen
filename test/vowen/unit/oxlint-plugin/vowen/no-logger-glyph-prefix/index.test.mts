import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-logger-glyph-prefix/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-logger-glyph-prefix', () => {
  it('flags leading status glyphs in logger calls and rewrites to semantic methods', () => {
    new RuleTester().run('no-logger-glyph-prefix', rule, {
      valid: [
        { code: "logger.success('Build done')\n" },
        { code: "console.log('✔ ok')\n" },
        {
          code: "// oxlint-disable-next-line vowen/no-logger-glyph-prefix -- sample table\nlogger.log('✔ row')\n",
        },
        { code: 'logger.log()\n' },
        { code: 'logger.log(123)\n' },
        { code: "const msg = '✔ ok'\nlogger.log(msg)\n" },
        { code: "logger.group('✔ group')\n" },
        {
          code: "logger.log('✔ plugin fixture')\n",
          filename:
            '.config/oxlint-plugin/vowen/no-logger-glyph-prefix/fixture.mts',
        },
      ],
      invalid: [
        {
          code: "logger.error('✖ Build failed')\n",
          errors: [{ messageId: 'glyphPrefix' }],
          output: "logger.fail('Build failed')\n",
        },
        {
          code: "logger.info('✔ Ready')\n",
          errors: [{ messageId: 'glyphPrefix' }],
          output: "logger.success('Ready')\n",
        },
        {
          code: 'logger.warn(`⚠ Slow step ${n}`)\n',
          errors: [{ messageId: 'glyphPrefix' }],
          output: 'logger.warn(`Slow step ${n}`)\n',
        },
        {
          code: "logger.success('✔ Done')\n",
          errors: [{ messageId: 'glyphPrefix' }],
          output: "logger.success('Done')\n",
        },
      ],
    })
  })

  it('supports context.sourceCode fallback when getSourceCode is absent', () => {
    let reported = 0
    const listener = rule.create({
      filename: 'src/app.mts',
      sourceCode: {
        getText: () => "logger.log('✔ Ready')",
      },
      report: () => {
        reported += 1
      },
    } as never)
    assert.ok(listener.CallExpression)
    listener.CallExpression({
      type: 'CallExpression',
      callee: {
        type: 'MemberExpression',
        object: { type: 'Identifier', name: 'logger' },
        property: { type: 'Identifier', name: 'log' },
      },
      arguments: [{ type: 'Literal', value: '✔ Ready' }],
    } as never)
    assert.equal(reported, 1)
  })
})
