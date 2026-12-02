import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-literal-control-char/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-literal-control-char', () => {
  it('flags raw control characters in string/template literals and escapes them', () => {
    const rawEsc = String.fromCharCode(0x1b)
    const rawBel = String.fromCharCode(0x07)
    const rawSoh = String.fromCharCode(0x01)
    const rawDel = String.fromCharCode(0x7f)
    new RuleTester().run('no-literal-control-char', rule, {
      valid: [
        { code: "export const ansi = '\\u001B[31mred\\u001B[0m'\n" },
        { code: "export const ws = 'a\\tb\\nc'\n" },
        { code: 'export const multiline = `a\tb\nc`\n' },
      ],
      invalid: [
        {
          code: `export const ansi = '${rawEsc}[31m'\n`,
          errors: [{ messageId: 'raw' }],
          output: "export const ansi = '\\u001B[31m'\n",
        },
        {
          code: `export const bell = \`ping${rawBel}\`\n`,
          errors: [{ messageId: 'raw' }],
          output: 'export const bell = `ping\\u0007`\n',
        },
        {
          code: `export const soh = '${rawSoh}'\n`,
          errors: [{ messageId: 'raw' }],
          output: "export const soh = '\\u0001'\n",
        },
        {
          code: `export const del = '${rawDel}'\n`,
          errors: [{ messageId: 'raw' }],
          output: "export const del = '\\u007F'\n",
        },
      ],
    })
  })

  it('ignores nodes with empty source text', () => {
    let reported = 0
    const listener = rule.create({
      sourceCode: { getText: () => '' },
      report: () => {
        reported += 1
      },
    } as never)
    listener.Literal({ type: 'Literal' } as never)
    assert.equal(reported, 0)
  })
})
