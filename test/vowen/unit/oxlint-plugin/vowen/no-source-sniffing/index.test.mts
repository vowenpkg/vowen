import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-source-sniffing/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-source-sniffing', () => {
  it('flags regex/string scans of source or *Source variables in scripts and tests', () => {
    new RuleTester().run('no-source-sniffing', rule, {
      valid: [
        {
          code: "const pkgText = readFileSync('package.json', 'utf8')\nassert.ok(pkgText.includes('vowen'))\n",
          filename: 'sample.test.mts',
        },
        {
          code: "const hookSource = 'abc'\nexport const has = hookSource.includes('abc')\n",
          filename: 'src/parser.mts',
        },
        {
          code: 'export const ok = getRegex().test(hookSource)\n',
          filename: 'scripts/check.mts',
        },
        {
          code: '// oxlint-disable-next-line vowen/no-source-sniffing -- scanner self-test\nconst ok = /foo/.test(hookSource)\nexport { ok }\n',
          filename: 'sample.test.mts',
        },
      ],
      invalid: [
        {
          code: 'export const ok = /runGuard/.test(hookSource)\n',
          filename: 'scripts/check.mts',
          errors: [{ messageId: 'sourceSniff' }],
        },
        {
          code: "export const ok = new RegExp('runGuard').test(hookSource)\n",
          filename: '.config/oxlint-plugin/vowen/sample/index.mts',
          errors: [{ messageId: 'sourceSniff' }],
        },
        {
          code: "assert.ok(source.includes('export default'))\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'sourceSniff' }],
        },
      ],
    })
  })

  it('guards missing regex object on member calls', () => {
    const reported: unknown[] = []
    const visitors = rule.create({
      filename: '/scripts/check.mts',
      sourceCode: { getAllComments: () => [] },
      report(entry: unknown) {
        reported.push(entry)
      },
    } as Parameters<typeof rule.create>[0])
    visitors.CallExpression?.({
      type: 'CallExpression',
      callee: {
        type: 'MemberExpression',
        property: { type: 'Identifier', name: 'test' },
      },
      arguments: [{ type: 'Identifier', name: 'source' }],
    } as never)
    assert.equal(reported.length, 0)
  })
})
