import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-typebox-schema/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-typebox-schema', () => {
  it('flags zod, valibot, ajv, joi, and yup imports in favor of @sinclair/typebox', () => {
    new RuleTester().run('prefer-typebox-schema', rule, {
      valid: [
        {
          code: "import { Type } from '@sinclair/typebox'\nexport const S = Type.Object({ ok: Type.Boolean() })\n",
        },
        {
          code: "// oxlint-disable-next-line vowen/prefer-typebox-schema -- repro fixture\nimport { z } from 'zod'\nexport { z }\n",
        },
      ],
      invalid: [
        {
          code: "import { z } from 'zod'\nexport { z }\n",
          errors: [{ messageId: 'banned' }],
        },
        {
          code: "import Ajv from 'ajv/dist/2020'\nexport { Ajv }\n",
          errors: [{ messageId: 'banned' }],
        },
        {
          code: "import * as v from 'valibot'\nimport Joi from 'joi'\nimport HapiJoi from '@hapi/joi'\nimport * as yup from 'yup'\nexport { HapiJoi, Joi, v, yup }\n",
          errors: [
            { messageId: 'banned' },
            { messageId: 'banned' },
            { messageId: 'banned' },
            { messageId: 'banned' },
          ],
        },
      ],
    })
  })

  it('ignores ImportDeclaration nodes with non-string source values', () => {
    const reports: unknown[] = []
    const visitor = rule.create({
      sourceCode: {
        getText: () => '',
        text: '',
      },
      report(arg: unknown) {
        reports.push(arg)
      },
    } as never)

    visitor.ImportDeclaration({ source: { value: 123 } } as never)
    visitor.ImportDeclaration({} as never)
    assert.equal(reports.length, 0)
  })
})
