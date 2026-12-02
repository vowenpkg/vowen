import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-inline-defer-async/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-inline-defer-async', () => {
  it('flags defer/async on inline script tags without src and removes the attribute', () => {
    new RuleTester().run('no-inline-defer-async', rule, {
      valid: [
        {
          code: 'export const html = \'<script src="/app.js" defer></script>\'\n',
        },
        { code: "export const html = '<script>init()</script>'\n" },
        {
          code: "export const num = 42\nexport const msg = 'hello'\nexport const tpl = `hello`\n",
        },
        {
          code: "export const html = '<script defer>init()</script>'\n",
          filename: '.config/oxlint-plugin/vowen/sample/index.mts',
        },
        {
          code: "// oxlint-disable-next-line vowen/no-inline-defer-async -- fixture\nexport const html = '<script defer>init()</script>'\n",
        },
      ],
      invalid: [
        {
          code: "export const html = '<script defer>init()</script>'\n",
          errors: [{ messageId: 'inlineDeferAsync' }],
          output: "export const html = '<script>init()</script>'\n",
        },
        {
          code: 'export const html = `<script async type="module">init()</script>`\n',
          errors: [{ messageId: 'inlineDeferAsync' }],
          output:
            'export const html = `<script type="module">init()</script>`\n',
        },
        {
          code: "export const html = '<script\\u0020defer>init()</script>'\n",
          errors: [{ messageId: 'inlineDeferAsync' }],
          output: null,
        },
      ],
    })
  })

  it('skips literal and template nodes lacking ranges', () => {
    const reports: unknown[] = []
    const visitors = rule.create({
      filename: 'src/view.mts',
      report(arg: unknown) {
        reports.push(arg)
      },
      sourceCode: { getText: () => '' },
    } as never) as {
      Literal?: ((node: unknown) => void) | undefined
      TemplateElement?: ((node: unknown) => void) | undefined
    }

    visitors.Literal?.({ type: 'Literal', value: '<script defer>' })
    visitors.TemplateElement?.({
      type: 'TemplateElement',
      value: { cooked: '<script async>', raw: '<script async>' },
    })
    assert.equal(reports.length, 0)
  })
})
