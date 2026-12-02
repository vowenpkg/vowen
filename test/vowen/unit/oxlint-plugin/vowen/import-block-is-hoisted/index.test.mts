import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/import-block-is-hoisted/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('import-block-is-hoisted', () => {
  it('requires static imports to precede executable statements', () => {
    new RuleTester().run('import-block-is-hoisted', rule, {
      valid: [
        {
          code: "import fs from 'node:fs'\nexport type Opts = { a: string }\nimport path from 'node:path'\nexport const x = fs.existsSync(path.resolve('.'))\n",
        },
        {
          code: "export * from './other.mts'\ninterface Local { a: string }\ntype Alias = string\nexport { x } from './x.mts'\nimport path from 'node:path'\nexport const p = path.sep\n",
        },
        {
          code: "'use strict'\nimport path from 'node:path'\nexport const p = path.sep\n",
        },
        {
          code: "const setup = 1\n// oxlint-disable-next-line vowen/import-block-hoisted -- intentional\nimport path from 'node:path'\nexport { setup, path }\n",
        },
      ],
      invalid: [
        {
          code: "const setup = 1\nimport path from 'node:path'\nexport { setup, path }\n",
          errors: [{ messageId: 'importAfterStatement' }],
        },
      ],
    })
  })

  it('ignores Program nodes without a body array', () => {
    const reports: unknown[] = []
    const visitors = rule.create({
      sourceCode: { text: '' },
      report(descriptor: unknown) {
        reports.push(descriptor)
      },
    } as never)
    visitors.Program({ type: 'Program' } as never)
    assert.equal(reports.length, 0)
  })
})
